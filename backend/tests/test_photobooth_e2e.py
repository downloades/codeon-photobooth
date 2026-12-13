from __future__ import annotations

import io

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import get_settings
from app.core.database import Base, SessionLocal, engine
from app.core.security import hash_password
from app.main import app
from app.models import Admin, InventoryReservation, PrintInventory, PrintJob
from app.services.bootstrap_service import ensure_bootstrap_data


def _make_dummy_jpeg(w: int = 800, h: int = 600) -> bytes:
    img = Image.new("RGB", (w, h), (40, 90, 160))
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=90)
    return buf.getvalue()


@pytest.fixture(scope="module")
def client():
    get_settings().ensure_dirs()
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        ensure_bootstrap_data(db)
        from tests.conftest import ensure_test_frame
        ensure_test_frame(db)
        if not db.query(Admin).filter(Admin.username == "super").first():
            db.add(Admin(username="super", display_name="총괄", role="super_admin", password_hash=hash_password("SuperPass123!")))
        if not db.query(Admin).filter(Admin.username == "op").first():
            db.add(Admin(username="op", display_name="운영자", role="operator", password_hash=hash_password("OpPass123!")))
        inv = db.query(PrintInventory).filter(PrintInventory.id == 1).first()
        inv.initial_quantity = 20
        inv.added_quantity = 0
        inv.emergency_reserve = 2
        inv.actual_used = 0
        inv.test_used = 0
        inv.defective_used = 0
        db.query(InventoryReservation).filter(InventoryReservation.status == "temp_reserved").update({"status": "released", "reserved_qty": 0})
        db.query(PrintJob).filter(PrintJob.status == "queued").update({"status": "cancelled"})
        db.commit()

    with TestClient(app) as c:
        yield c


def _login(c: TestClient, username: str, password: str) -> str:
    r = c.post("/api/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return r.json()["csrf_token"]


def test_full_photobooth_lifecycle(client: TestClient):
    csrf = _login(client, "super", "SuperPass123!")
    headers = {"X-CSRF-Token": csrf}

    # Enable 1 retake for lifecycle retake verification
    rs = client.put("/api/admin/settings", json={"max_retakes": 1}, headers=headers)
    assert rs.status_code == 200

    # 1. Batch issue 5 tickets
    r = client.post("/api/admin/tickets/batches", json={"name": "테스트배치", "quantity": 5, "is_test": False}, headers=headers)
    assert r.status_code == 200
    batch_id = r.json()["id"]

    # 2. Fetch tickets & verify masked/structure
    r = client.get(f"/api/admin/tickets?batch_id={batch_id}")
    assert r.status_code == 200
    tickets = r.json()["items"]
    assert len(tickets) == 5
    t1 = tickets[0]
    t2 = tickets[1]

    # 3. Generate A4 4-up, 6-up, 10-up duplex PDF & alignment test PDF
    for layout in ("4", "6", "10"):
        rp = client.post("/api/admin/tickets/pdf", json={"scope": "batch", "batch_id": batch_id, "layout_type": layout, "mode": "duplex"}, headers=headers)
        assert rp.status_code == 200
        assert rp.content.startswith(b"%PDF-")
    ra = client.get("/api/admin/tickets/pdf/alignment-test?layout_type=4")
    assert ra.status_code == 200 and ra.content.startswith(b"%PDF-")

    # 4. Reject management_no and queue_no on kiosk verify
    r_mgmt = client.post("/api/kiosk/tickets/verify", json={"code_or_token": t1["management_no"]})
    assert r_mgmt.status_code == 400
    assert "앞면" in r_mgmt.json()["detail"]

    r_q = client.post("/api/kiosk/tickets/verify", json={"code_or_token": "001번"})
    assert r_q.status_code == 400

    # 5. Verify with lowercase/no-hyphen capture code -> normalized
    raw_code = t1["capture_code"].replace("-", "").lower()
    rv = client.post("/api/kiosk/tickets/verify", json={"code_or_token": raw_code})
    assert rv.status_code == 200, rv.text
    sess_token = rv.json()["session_token"]
    k_hdr = {"X-Capture-Session": sess_token}

    # Verify temp reservation of 1 sheet
    inv = client.get("/api/admin/inventory").json()
    assert inv["temp_reserved"] == 1

    # 6. Save recipient + consent
    rr = client.post(
        "/api/kiosk/session/recipient",
        json={"name": "김코드", "student_id": "10203", "phone": "01012345678", "consent_agreed": True},
        headers=k_hdr,
    )
    assert rr.status_code == 200

    # 7. Select frame
    status_data = client.get("/api/kiosk/status").json()
    frame_id = status_data["frames"][0]["id"]
    rf = client.post("/api/kiosk/session/frame", json={"frame_id": frame_id}, headers=k_hdr)
    assert rf.status_code == 200

    # 8. Upload 4 cuts (attempt 1) + finalize
    jpeg_bytes = _make_dummy_jpeg()
    for slot in range(1, 5):
        ru = client.post(
            "/api/kiosk/session/upload",
            data={"slot_index": str(slot), "attempt_no": "1"},
            files={"file": (f"c{slot}.jpg", jpeg_bytes, "image/jpeg")},
            headers=k_hdr,
        )
        assert ru.status_code == 200

    rfin = client.post("/api/kiosk/session/finalize", headers=k_hdr)
    assert rfin.status_code == 200
    assert rfin.json()["can_retake"] is True

    # 9. Retake once -> allowed; 2nd retake -> blocked
    rret1 = client.post("/api/kiosk/session/retake", headers=k_hdr)
    assert rret1.status_code == 200
    assert rret1.json()["current_attempt"] == 2

    rret2 = client.post("/api/kiosk/session/retake", headers=k_hdr)
    assert rret2.status_code == 409

    for slot in range(1, 5):
        ru2 = client.post(
            "/api/kiosk/session/upload",
            data={"slot_index": str(slot), "attempt_no": "2"},
            files={"file": (f"c{slot}.jpg", jpeg_bytes, "image/jpeg")},
            headers=k_hdr,
        )
        assert ru2.status_code == 200

    rfin2 = client.post("/api/kiosk/session/finalize", headers=k_hdr)
    assert rfin2.status_code == 200
    assert rfin2.json()["can_retake"] is False

    # Verify composited image is 1200x1800 JPEG
    rprev = client.get("/api/kiosk/session/preview", headers=k_hdr)
    assert rprev.status_code == 200
    im = Image.open(io.BytesIO(rprev.content))
    assert im.size == (1200, 1800)

    # 10. Submit print order for 3 copies
    rpo = client.post("/api/kiosk/session/print-order", json={"copies": 3}, headers=k_hdr)
    assert rpo.status_code == 200
    qno = rpo.json()["display_queue_no"]
    assert qno.endswith("번")

    # Re-verifying used ticket must be blocked
    rv_used = client.post("/api/kiosk/tickets/verify", json={"code_or_token": t1["capture_code"]})
    assert rv_used.status_code == 409

    # 11. Abort t2 session releases temp reservation
    rv2 = client.post("/api/kiosk/tickets/verify", json={"code_or_token": t2["capture_code"]})
    assert rv2.status_code == 200
    client.post("/api/kiosk/session/abort", headers={"X-Capture-Session": rv2.json()["session_token"]})

    # 12. Register Print Agent & process job (max 1 agent allowed)
    from app.models import PrintAgent
    with SessionLocal() as db:
        db.query(PrintAgent).delete()
        db.commit()
    rag = client.post("/api/admin/agents", json={"name": "PC-1", "device_name": "PC-1"}, headers=headers)
    assert rag.status_code == 200
    ag_token = rag.json()["agent_token"]
    ag_hdr = {"Authorization": f"Bearer {ag_token}"}

    rhb = client.post(
        "/api/agent/heartbeat",
        json={"status": "online", "version": "1.0.0", "selected_printer": "Canon SELPHY CP1500", "printer_status": "connected", "auto_print_enabled": True},
        headers=ag_hdr,
    )
    assert rhb.status_code == 200

    rpoll = client.post("/api/agent/poll", headers=ag_hdr)
    assert rpoll.status_code == 200
    job = rpoll.json()["job"]
    assert job is not None
    assert job["copies_requested"] == 3
    assert "name" not in job and "phone" not in job  # No PII!

    rimg = client.get(job["image_url"], headers=ag_hdr)
    assert rimg.status_code == 200

    # Agent reports needs_check -> display board must NOT show ready yet!
    rrep = client.post(
        f"/api/agent/jobs/{job['job_id']}/report",
        json={
            "status": "needs_check",
            "units": [{"unit_uid": u["unit_uid"], "status": "sent_to_spooler", "paper_consumed": False} for u in job["units"]],
        },
        headers=ag_hdr,
    )
    assert rrep.status_code == 200

    disp1 = client.get("/api/display/status", headers={"X-Display-Token": "test-display-token"}).json()
    assert qno not in disp1["ready"]

    # Operator confirms physical output
    rconf = client.post(f"/api/admin/print-jobs/{job['job_id']}/confirm", json={"confirmed_copies": 3, "defective_copies": 0}, headers=headers)
    assert rconf.status_code == 200

    disp2 = client.get("/api/display/status", headers={"X-Display-Token": "test-display-token"}).json()
    assert qno in disp2["ready"]

    # 13. Masked PII vs Re-auth unmasked PII
    tdet = client.get(f"/api/admin/tickets/{t1['id']}").json()
    assert tdet["recipient_masked"]["name"] == "김○○"
    assert tdet["recipient_masked"]["phone"] == "010-****-5678"

    rpii_blocked = client.get(f"/api/admin/tickets/{t1['id']}/pii")
    assert rpii_blocked.status_code == 428

    rreauth = client.post("/api/auth/reauth", json={"password": "SuperPass123!"}, headers=headers)
    assert rreauth.status_code == 200
    rpii_ok = client.get(f"/api/admin/tickets/{t1['id']}/pii").json()
    assert rpii_ok["name"] == "김코드"
    # Second PII read must require fresh reauth
    assert client.get(f"/api/admin/tickets/{t1['id']}/pii").status_code == 428

    # 14. Claim & duplicate claim prevention
    rcl = client.post(f"/api/admin/tickets/{t1['id']}/claim", json={"delivered_copies": 3}, headers=headers)
    assert rcl.status_code == 200
    rcl_dup = client.post(f"/api/admin/tickets/{t1['id']}/claim", json={"delivered_copies": 1}, headers=headers)
    assert rcl_dup.status_code == 409

    # Display board removes claimed number
    disp3 = client.get("/api/display/status", headers={"X-Display-Token": "test-display-token"}).json()
    assert qno not in disp3["ready"]

    # 15. Reissue captured ticket -> claim_only=True, cannot capture
    rreis = client.post(f"/api/admin/tickets/{t1['id']}/reissue", json={"reason": "티켓 분실"}, headers=headers)
    assert rreis.status_code == 200
    assert rreis.json()["is_claim_only"] is True
    rv_claim_only = client.post("/api/kiosk/tickets/verify", json={"code_or_token": rreis.json()["capture_code"]})
    assert rv_claim_only.status_code in (403, 409)

    # 16. Excel export & SQLite backup
    rex = client.get("/api/admin/export?fmt=xlsx&include_pii=false")
    assert rex.status_code == 200
    rbk = client.post("/api/admin/backup/create", headers=headers)
    assert rbk.status_code == 200
    assert rbk.json()["size_bytes"] > 0

    # 17. Permanent delete
    assert client.post("/api/auth/reauth", json={"password": "SuperPass123!"}, headers=headers).status_code == 200
    new_tid = rreis.json()["id"]
    new_mgmt = rreis.json()["management_no"]
    rdel = client.request("DELETE", f"/api/admin/tickets/{new_tid}", json={"confirm_management_no": new_mgmt}, headers=headers)
    assert rdel.status_code == 200


def test_six_shot_select_four_and_new_features(client: TestClient):
    csrf = _login(client, "super", "SuperPass123!")
    headers = {"X-CSRF-Token": csrf}

    # Frame creation without slug (multiple frames with Korean name)
    png_buf = io.BytesIO()
    Image.new("RGBA", (1200, 1800), (255, 255, 255, 255)).save(png_buf, format="PNG")
    png_bytes = png_buf.getvalue()
    rf1 = client.post(
        "/api/admin/frames",
        data={"name": "테스트 프레임"},
        files={"bg_file": ("bg1.png", png_bytes, "image/png")},
        headers=headers,
    )
    assert rf1.status_code == 200, rf1.text
    rf2 = client.post(
        "/api/admin/frames",
        data={"name": "테스트 프레임"},
        files={"bg_file": ("bg2.png", png_bytes, "image/png")},
        headers=headers,
    )
    assert rf2.status_code == 200, rf2.text
    assert rf1.json()["slug"] != rf2.json()["slug"]

    # Create a ticket and test recipient validation + 6-shot upload -> 4-cut selection
    rb = client.post("/api/admin/tickets/batches", json={"name": "6컷배치", "quantity": 1, "is_test": False}, headers=headers)
    assert rb.status_code == 200
    t = client.get(f"/api/admin/tickets?batch_id={rb.json()['id']}").json()["items"][0]

    rv = client.post("/api/kiosk/tickets/verify", json={"code_or_token": t["capture_code"]})
    assert rv.status_code == 200
    k_hdr = {"X-Capture-Session": rv.json()["session_token"]}

    # Invalid recipient name (digits) and invalid student_id (letters)
    assert client.post(
        "/api/kiosk/session/recipient",
        json={"name": "홍길동123", "student_id": "10305", "phone": "01012345678", "consent_agreed": True},
        headers=k_hdr,
    ).status_code == 400
    assert client.post(
        "/api/kiosk/session/recipient",
        json={"name": "Hong Gil", "student_id": "1030a", "phone": "01012345678", "consent_agreed": True},
        headers=k_hdr,
    ).status_code == 400

    # Valid English+space recipient name & numeric student_id
    assert client.post(
        "/api/kiosk/session/recipient",
        json={"name": "Hong Gil", "student_id": "10305", "phone": "01012345678", "consent_agreed": True},
        headers=k_hdr,
    ).status_code == 200

    frame_id = rf1.json()["id"]
    assert client.post("/api/kiosk/session/frame", json={"frame_id": frame_id}, headers=k_hdr).status_code == 200

    jpeg_bytes = _make_dummy_jpeg()
    for slot in range(1, 7):
        ru = client.post(
            "/api/kiosk/session/upload",
            data={"slot_index": str(slot), "attempt_no": "1"},
            files={"file": (f"c{slot}.jpg", jpeg_bytes, "image/jpeg")},
            headers=k_hdr,
        )
        assert ru.status_code == 200

    st = client.get("/api/kiosk/session/state", headers=k_hdr)
    assert st.status_code == 200
    assert st.json()["uploaded_slots"] == [1, 2, 3, 4, 5, 6]

    rp6 = client.get("/api/kiosk/session/photos/6", headers=k_hdr)
    assert rp6.status_code == 200

    rfin = client.post("/api/kiosk/session/finalize", json={"selected_slots": [2, 4, 5, 6]}, headers=k_hdr)
    assert rfin.status_code == 200

    # Submit print order and test bulk queue clear (with reauth)
    assert client.post("/api/kiosk/session/print-order", json={"copies": 1}, headers=k_hdr).status_code == 200
    assert client.post("/api/auth/reauth", json={"password": "SuperPass123!"}, headers=headers).status_code == 200
    rclear = client.post("/api/admin/print-queue/clear-all", headers=headers)
    assert rclear.status_code == 200
    assert rclear.json()["cancelled_orders"] >= 1
