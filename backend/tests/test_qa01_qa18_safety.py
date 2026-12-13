from __future__ import annotations

import concurrent.futures
import io
import os
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import get_settings
from app.core.database import Base, SessionLocal, engine
from app.core.security import hash_password
from app.main import app
from app.models import Admin, CaptureSession, InventoryReservation, PrintAgent, PrintInventory, PrintJob, Ticket
from app.services.bootstrap_service import ensure_bootstrap_data


def _make_jpeg() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (600, 800), (60, 110, 170)).save(buf, format="JPEG", quality=85)
    return buf.getvalue()


@pytest.fixture(scope="module")
def client():
    get_settings().ensure_dirs()
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        ensure_bootstrap_data(db)
        from tests.conftest import ensure_test_frame
        ensure_test_frame(db)
        if not db.query(Admin).filter(Admin.username == "qa_super").first():
            db.add(Admin(username="qa_super", display_name="QA총괄", role="super_admin", password_hash=hash_password("QaSuper123!")))
        inv = db.query(PrintInventory).filter(PrintInventory.id == 1).first()
        inv.initial_quantity = 50
        inv.added_quantity = 0
        inv.emergency_reserve = 5
        inv.actual_used = 0
        inv.test_used = 0
        inv.defective_used = 0
        db.query(InventoryReservation).filter(InventoryReservation.status == "temp_reserved").update({"status": "released", "reserved_qty": 0})
        db.query(PrintJob).filter(PrintJob.status == "queued").update({"status": "cancelled"})
        db.query(PrintAgent).update({"is_active": False})
        db.commit()

    with TestClient(app) as c:
        yield c


_LOGIN_SEQ = 0


def _login(c: TestClient, username: str, password: str) -> str:
    global _LOGIN_SEQ
    _LOGIN_SEQ += 1
    r = c.post("/api/auth/login", json={"username": username, "password": password}, headers={"X-Forwarded-For": f"10.1.0.{_LOGIN_SEQ}"})
    assert r.status_code == 200, r.text
    return r.json()["csrf_token"]


def test_qa01_qa16_claim_guard_and_concurrent_claims(client: TestClient):
    csrf = _login(client, "qa_super", "QaSuper123!")
    hdr = {"X-CSRF-Token": csrf}

    b = client.post("/api/admin/tickets/batches", json={"name": "QA01배치", "quantity": 2}, headers=hdr).json()
    tickets = client.get(f"/api/admin/tickets?batch_id={b['id']}").json()["items"]
    t = tickets[0]

    # Complete capture + print order (3 copies), currently queued (confirmed=0)
    rv = client.post("/api/kiosk/tickets/verify", json={"code_or_token": t["capture_code"]})
    assert rv.status_code == 200
    khdr = {"X-Capture-Session": rv.json()["session_token"]}
    client.post("/api/kiosk/session/recipient", json={"name": "김수령", "student_id": "10101", "phone": "01011112222", "consent_agreed": True}, headers=khdr)
    fid = client.get("/api/kiosk/status").json()["frames"][0]["id"]
    client.post("/api/kiosk/session/frame", json={"frame_id": fid}, headers=khdr)
    jpg = _make_jpeg()
    for s in range(1, 5):
        client.post("/api/kiosk/session/upload", data={"slot_index": str(s), "attempt_no": "1"}, files={"file": (f"{s}.jpg", jpg, "image/jpeg")}, headers=khdr)
    client.post("/api/kiosk/session/finalize", headers=khdr)
    client.post("/api/kiosk/session/print-order", json={"copies": 3}, headers=khdr)

    # QA-01: deliverable_copies MUST be 0 when confirmed=0, and claim MUST fail with 409!
    det = client.get(f"/api/admin/tickets/{t['id']}").json()
    assert det["claim"]["deliverable_copies"] == 0
    r_claim0 = client.post(f"/api/admin/tickets/{t['id']}/claim", json={"delivered_copies": 3}, headers=hdr)
    assert r_claim0.status_code == 409

    # QA-02: queued job CANNOT be auto-confirmed without manual_confirm=True + reason
    job_id = det["jobs"][0]["id"]
    r_auto_q = client.post(f"/api/admin/print-jobs/{job_id}/confirm", json={"add_confirmed_copies": 2}, headers=hdr)
    assert r_auto_q.status_code == 409

    # Manual confirm 2 copies with reason
    r_man = client.post(
        f"/api/admin/print-jobs/{job_id}/confirm",
        json={"add_confirmed_copies": 2, "manual_confirm": True, "note": "수동 직접 인화 2매 완료"},
        headers=hdr,
    )
    assert r_man.status_code == 200

    # Deliver 1 copy -> partial, deliverable becomes 1
    r_c1 = client.post(f"/api/admin/tickets/{t['id']}/claim", json={"delivered_copies": 1}, headers=hdr)
    assert r_c1.status_code == 200
    assert r_c1.json()["claim_status"] == "partial"

    det2 = client.get(f"/api/admin/tickets/{t['id']}").json()
    assert det2["claim"]["deliverable_copies"] == 1

    # Trying to deliver 2 when only 1 deliverable -> 400
    assert client.post(f"/api/admin/tickets/{t['id']}/claim", json={"delivered_copies": 2}, headers=hdr).status_code == 400

    # Concurrent claim for remaining 1 copy -> ONLY ONE succeeds, other gets 409!
    def do_claim():
        return client.post(f"/api/admin/tickets/{t['id']}/claim", json={"delivered_copies": 1}, headers=hdr)

    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        res = [f.result().status_code for f in [pool.submit(do_claim), pool.submit(do_claim)]]
    assert sorted(res) == [200, 409]


def test_qa03_qa13_qa15_display_eta_and_auto_pause(client: TestClient):
    csrf = _login(client, "qa_super", "QaSuper123!")
    hdr = {"X-CSRF-Token": csrf}

    # With no online agent/printer ready, display MUST hide ETA and show delay_message
    disp = client.get("/api/display/status", headers={"X-Display-Token": "test-display-token"}).json()
    assert disp["is_delayed"] is True
    assert disp["estimated_wait_seconds"] is None
    assert "지연" in disp["delay_message"]

    # Enable auto_pause_on_printer_error -> kiosk status & verify block new intake
    client.put("/api/admin/settings", json={"auto_pause_on_printer_error": True}, headers=hdr)
    ks = client.get("/api/kiosk/status").json()
    assert ks["auto_paused_printer"] is True
    assert ks["can_accept_new"] is False
    client.put("/api/admin/settings", json={"auto_pause_on_printer_error": False}, headers=hdr)


def test_qa05_qa11_pdf_11_tickets_and_batches(client: TestClient):
    csrf = _login(client, "qa_super", "QaSuper123!")
    hdr = {"X-CSRF-Token": csrf}

    # Test print creates __SYSTEM_TEST_PRINT__ which MUST NOT appear in /batches
    client.post("/api/admin/print-jobs/test", headers=hdr)
    batches = client.get("/api/admin/tickets/batches").json()
    assert all(b["name"] != "__SYSTEM_TEST_PRINT__" for b in batches)

    # Issue 11 test tickets -> 4-up duplex preview MUST be 3 sheets, 6 pages
    b11 = client.post("/api/admin/tickets/batches", json={"name": "11매테스트", "quantity": 11, "is_test": True}, headers=hdr).json()
    prev4 = client.post("/api/admin/tickets/pdf/preview", json={"scope": "batch", "batch_id": b11["id"], "layout_type": "4", "mode": "duplex"}, headers=hdr).json()
    assert prev4["ticket_count"] == 11
    assert prev4["sheet_count"] == 3
    assert prev4["pdf_page_count"] == 6

    for layout in ("4", "6", "10"):
        pdf = client.post("/api/admin/tickets/pdf", json={"scope": "batch", "batch_id": b11["id"], "layout_type": layout, "mode": "duplex"}, headers=hdr)
        assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF-")


def test_qa12_7_1_session_ownership_and_expiration(client: TestClient):
    csrf = _login(client, "qa_super", "QaSuper123!")
    hdr = {"X-CSRF-Token": csrf}

    b = client.post("/api/admin/tickets/batches", json={"name": "세션소유권", "quantity": 2}, headers=hdr).json()
    t = client.get(f"/api/admin/tickets?batch_id={b['id']}").json()["items"][0]

    # Device A verifies ticket -> gets kiosk_owner cookie
    rv_a = client.post("/api/kiosk/tickets/verify", json={"code_or_token": t["capture_code"]})
    assert rv_a.status_code == 200
    assert "kiosk_owner" in rv_a.cookies

    # Device B (fresh TestClient without Device A's cookie/header) tries to hijack with ONLY capture_code -> 409!
    with TestClient(app) as client_b:
        rv_b = client_b.post("/api/kiosk/tickets/verify", json={"code_or_token": t["capture_code"]})
        assert rv_b.status_code == 409

    # Admin terminates stale session -> temp reservation released cleanly
    sessions = client.get("/api/admin/capture-sessions").json()
    target_s = next((s for s in sessions if s["management_no"] == t["management_no"]), None)
    assert target_s is not None
    r_term = client.post(f"/api/admin/capture-sessions/{target_s['session_id']}/terminate", headers=hdr)
    assert r_term.status_code == 200


def test_qa18_pre_event_test_cleanup(client: TestClient):
    csrf = _login(client, "qa_super", "QaSuper123!")
    hdr = {"X-CSRF-Token": csrf}

    # Cleanup cancels pending test jobs while preserving real event data & test_used
    r_clean = client.post("/api/admin/test-cleanup", headers=hdr)
    assert r_clean.status_code == 200
    summary = client.get("/api/admin/test-summary").json()
    assert summary["pending_test_or_mock_jobs"] == 0


def test_7_2_multi_agent_exclusive_job_lock(client: TestClient):
    csrf = _login(client, "qa_super", "QaSuper123!")
    hdr = {"X-CSRF-Token": csrf}

    # Ensure clean queue
    client.post("/api/admin/test-cleanup", headers=hdr)

    # Clean existing agents, then verify max-1 agent registration limit
    from app.core.database import SessionLocal
    from app.core.security import generate_secure_token, hash_token
    from app.models import PrintAgent

    with SessionLocal() as db:
        db.query(PrintAgent).delete()
        db.commit()

    ag1_res = client.post("/api/admin/agents", json={"name": "PC-A", "device_name": "PC-A"}, headers=hdr)
    assert ag1_res.status_code == 200
    ag1 = ag1_res.json()

    ag2_blocked = client.post("/api/admin/agents", json={"name": "PC-B", "device_name": "PC-B"}, headers=hdr)
    assert ag2_blocked.status_code == 400

    # Insert a second agent directly in DB to verify exclusive job lock under concurrent polling
    raw_tok2 = generate_secure_token(32)
    with SessionLocal() as db:
        db.add(PrintAgent(name="PC-B", device_name="PC-B", token_hash=hash_token(raw_tok2), is_approved=True, is_active=True))
        db.commit()

    h1 = {"Authorization": f"Bearer {ag1['agent_token']}"}
    h2 = {"Authorization": f"Bearer {raw_tok2}"}

    for h in (h1, h2):
        client.post("/api/agent/heartbeat", json={"status": "online", "selected_printer": "CP1500", "printer_status": "connected", "auto_print_enabled": True}, headers=h)

    # Create 1 queued test job
    client.post("/api/admin/print-jobs/test", headers=hdr)

    # Concurrent poll from both PCs -> ONLY ONE gets the job, the other gets None!
    def poll(auth_hdr):
        with TestClient(app) as c_ag:
            return c_ag.post("/api/agent/poll", headers=auth_hdr).json()["job"]

    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        jobs = [f.result() for f in [pool.submit(poll, h1), pool.submit(poll, h2)]]
    non_null = [j for j in jobs if j is not None]
    assert len(non_null) == 1
