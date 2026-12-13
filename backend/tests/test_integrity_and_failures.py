from __future__ import annotations

import concurrent.futures
import io
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import get_settings
from app.core.database import Base, SessionLocal, engine
from app.core.security import hash_password, mask_name, mask_phone, mask_student_id, normalize_capture_code
from app.main import app
from app.models import Admin, InventoryReservation, PrintInventory, PrintJob, PrintOrder, Recipient
from app.services.bootstrap_service import ensure_bootstrap_data


def _make_jpeg() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (600, 800), (80, 120, 160)).save(buf, format="JPEG", quality=85)
    return buf.getvalue()


@pytest.fixture(scope="module")
def client():
    get_settings().ensure_dirs()
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        ensure_bootstrap_data(db)
        from tests.conftest import ensure_test_frame
        ensure_test_frame(db)
        if not db.query(Admin).filter(Admin.username == "super_int").first():
            db.add(Admin(username="super_int", display_name="총괄", role="super_admin", password_hash=hash_password("SuperPass123!")))
        if not db.query(Admin).filter(Admin.username == "op_int").first():
            db.add(Admin(username="op_int", display_name="운영자", role="operator", password_hash=hash_password("OpPass123!")))
        inv = db.query(PrintInventory).filter(PrintInventory.id == 1).first()
        inv.initial_quantity = 6
        inv.added_quantity = 0
        inv.emergency_reserve = 1
        inv.actual_used = 0
        inv.test_used = 0
        inv.defective_used = 0
        # Release any leftover temp reservations from previous module tests
        db.query(InventoryReservation).filter(InventoryReservation.status == "temp_reserved").update({"status": "released", "reserved_qty": 0})
        db.commit()

    with TestClient(app) as c:
        yield c


def _login(c: TestClient, username: str, password: str) -> str:
    r = c.post("/api/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return r.json()["csrf_token"]


def test_security_helpers_unit():
    assert normalize_capture_code(" ab7k x9p2 ") == "AB7K-X9P2"
    assert mask_name("홍길동") == "홍○○"
    assert mask_name("이산") == "이○"
    assert mask_student_id("10305") == "10***"
    assert mask_phone("010-1234-5678") == "010-****-5678"


def test_rbac_and_password_change(client: TestClient):
    op_csrf = _login(client, "op_int", "OpPass123!")
    op_hdr = {"X-CSRF-Token": op_csrf}

    # Operator cannot issue tickets, view settings, register agents, or view PII
    assert client.post("/api/admin/tickets/batches", json={"name": "x", "quantity": 1}, headers=op_hdr).status_code == 403
    assert client.put("/api/admin/settings", json={"countdown_seconds": 3}, headers=op_hdr).status_code == 403
    assert client.post("/api/admin/agents", json={"name": "a", "device_name": "a"}, headers=op_hdr).status_code == 403
    assert client.get("/api/admin/tickets/1/pii").status_code == 403

    # Operator CAN change own password
    assert client.post("/api/auth/change-password", json={"current_password": "wrong", "new_password": "NewOpPass123!"}, headers=op_hdr).status_code == 401
    assert client.post("/api/auth/change-password", json={"current_password": "OpPass123!", "new_password": "NewOpPass123!"}, headers=op_hdr).status_code == 200
    _login(client, "op_int", "NewOpPass123!")


def test_corrupted_upload_and_double_click_print_order(client: TestClient):
    csrf = _login(client, "super_int", "SuperPass123!")
    hdr = {"X-CSRF-Token": csrf}

    b = client.post("/api/admin/tickets/batches", json={"name": "무결성배치", "quantity": 4}, headers=hdr).json()
    tickets = client.get(f"/api/admin/tickets?batch_id={b['id']}").json()["items"]
    t = tickets[0]

    # Concurrent verify on same ticket from fresh clients: ONLY ONE succeeds (200), other is blocked (409) by 7.1 ownership!
    def do_verify():
        with TestClient(app) as c_tmp:
            return c_tmp.post("/api/kiosk/tickets/verify", json={"code_or_token": t["capture_code"]}).status_code

    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        res_codes = sorted([f.result() for f in [pool.submit(do_verify), pool.submit(do_verify)]])
    assert res_codes == [200, 409]

    # Terminate that active session so the main `client` can start fresh and get its own kiosk_owner cookie
    active_sessions = client.get("/api/admin/capture-sessions").json()
    for s in active_sessions:
        if s["management_no"] == t["management_no"]:
            client.post(f"/api/admin/capture-sessions/{s['session_id']}/terminate", headers=hdr)

    rv = client.post("/api/kiosk/tickets/verify", json={"code_or_token": t["capture_code"]})
    assert rv.status_code == 200
    sess_token = rv.json()["session_token"]
    khdr = {"X-Capture-Session": sess_token}

    # Inv has 6 total - 1 emergency = 5 available; 1 temp reserved -> 4 available_for_new
    inv = client.get("/api/admin/inventory").json()
    assert inv["temp_reserved"] == 1
    assert inv["available_for_new"] == 4

    # Recipient + frame
    assert client.post("/api/kiosk/session/recipient", json={"name": "박무결", "student_id": "20101", "phone": "01099998888", "consent_agreed": True}, headers=khdr).status_code == 200
    fid = client.get("/api/kiosk/status").json()["frames"][0]["id"]
    assert client.post("/api/kiosk/session/frame", json={"frame_id": fid}, headers=khdr).status_code == 200

    # Corrupted image upload -> rejected 400 + ErrorLog recorded, ticket NOT marked used
    r_bad = client.post(
        "/api/kiosk/session/upload",
        data={"slot_index": "1", "attempt_no": "1"},
        files={"file": ("bad.jpg", b"NOT_A_JPEG_BYTES", "image/jpeg")},
        headers=khdr,
    )
    assert r_bad.status_code == 400
    errs = client.get("/api/admin/logs/errors?resolved=false").json()
    assert any(e["code"] == "UPLOAD_INVALID" for e in errs)

    # Upload 4 valid cuts + finalize
    jpg = _make_jpeg()
    for s in range(1, 5):
        assert client.post("/api/kiosk/session/upload", data={"slot_index": str(s), "attempt_no": "1"}, files={"file": (f"{s}.jpg", jpg, "image/jpeg")}, headers=khdr).status_code == 200
    assert client.post("/api/kiosk/session/finalize", headers=khdr).status_code == 200

    # Over-inventory print order (max_print_copies=4, available=5 including my 1 temp) -> test with 2nd ticket reserving 3 first
    t2 = tickets[1]
    rv2 = client.post("/api/kiosk/tickets/verify", json={"code_or_token": t2["capture_code"]})
    assert rv2.status_code == 200

    # Now available_for_new is 3 (6 total - 1 emergency - 2 temp reserved = 3)
    # Double-click print-order for 3 copies -> second call blocked or idempotent, only ONE PrintOrder & ONE PrintJob created!
    rpo1 = client.post("/api/kiosk/session/print-order", json={"copies": 3}, headers=khdr)
    rpo2 = client.post("/api/kiosk/session/print-order", json={"copies": 3}, headers=khdr)
    assert rpo1.status_code == 200 and rpo2.status_code in (200, 409)

    with SessionLocal() as db:
        orders_cnt = db.query(PrintOrder).filter(PrintOrder.ticket_id == t["id"]).count()
        jobs_cnt = db.query(PrintJob).join(PrintOrder).filter(PrintOrder.ticket_id == t["id"]).count()
        assert orders_cnt == 1
        assert jobs_cnt == 1


def test_partial_print_failure_and_privacy_purge(client: TestClient):
    csrf = _login(client, "super_int", "SuperPass123!")
    hdr = {"X-CSRF-Token": csrf}

    # Register agent and poll existing 3-copy job
    ag = client.post("/api/admin/agents", json={"name": "PC-INT", "device_name": "PC-INT"}, headers=hdr).json()
    ag_hdr = {"Authorization": f"Bearer {ag['agent_token']}"}
    client.post("/api/agent/heartbeat", json={"status": "online", "selected_printer": "CP1500", "printer_status": "connected", "auto_print_enabled": True}, headers=ag_hdr)
    job = client.post("/api/agent/poll", headers=ag_hdr).json()["job"]
    assert job is not None

    # Partial failure: 2 confirmed, 1 failed with paper_consumed=True
    units_rep = [
        {"unit_uid": job["units"][0]["unit_uid"], "status": "confirmed", "paper_consumed": True},
        {"unit_uid": job["units"][1]["unit_uid"], "status": "confirmed", "paper_consumed": True},
        {"unit_uid": job["units"][2]["unit_uid"], "status": "failed", "paper_consumed": True, "error_message": "용지 걸림"},
    ]
    rrep = client.post(f"/api/agent/jobs/{job['job_id']}/report", json={"status": "failed", "error_message": "1매 용지 걸림", "units": units_rep}, headers=ag_hdr)
    assert rrep.status_code == 200

    inv = client.get("/api/admin/inventory").json()
    assert inv["actual_used"] == 2
    assert inv["defective_used"] == 1

    # Partial reprint for ONLY 1 remaining copy
    rret = client.post(f"/api/admin/print-jobs/{job['job_id']}/retry", json={"copies": 1, "reason": "1매 용지 걸림 재인화"}, headers=hdr)
    assert rret.status_code == 200

    # Privacy purge on expired retention
    with SessionLocal() as db:
        rec = db.query(Recipient).first()
        rec.retention_until = datetime.now(timezone.utc) - timedelta(days=1)
        db.commit()

    exp = client.get("/api/admin/privacy/expired").json()
    assert len(exp) >= 1

    # Re-auth and purge
    client.post("/api/auth/reauth", json={"password": "SuperPass123!"}, headers=hdr)
    rpurge = client.post("/api/admin/privacy/purge", headers=hdr)
    assert rpurge.status_code == 200
    assert rpurge.json()["purged_count"] >= 1
