from __future__ import annotations

import concurrent.futures
import io
import os
import statistics
import tempfile
import threading
import time
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image

_TMP = tempfile.TemporaryDirectory()
os.environ["APP_ENV"] = "production"
os.environ["DATABASE_URL"] = f"sqlite:///{Path(_TMP.name) / 'loadtest.db'}"
os.environ["STORAGE_DIR"] = str(Path(_TMP.name) / "storage")
os.environ["BACKUP_DIR"] = str(Path(_TMP.name) / "backups")
os.environ["LOG_DIR"] = str(Path(_TMP.name) / "logs")
os.environ["DISPLAY_DEVICE_TOKEN"] = "load-display-token"

from app.core.config import get_settings  # noqa: E402
from app.core.database import Base, SessionLocal, engine  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Admin, PrintInventory  # noqa: E402
from app.services.bootstrap_service import ensure_bootstrap_data  # noqa: E402


def _make_jpeg() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (900, 1200), (55, 110, 175)).save(buf, format="JPEG", quality=88)
    return buf.getvalue()


def main() -> None:
    get_settings().ensure_dirs()
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        ensure_bootstrap_data(db)
        db.add(Admin(username="loadadmin", display_name="부하테스트", role="super_admin", password_hash=hash_password("LoadPass123!")))
        inv = db.query(PrintInventory).filter(PrintInventory.id == 1).first()
        inv.initial_quantity = 220
        inv.emergency_reserve = 10
        db.commit()

    jpg_bytes = _make_jpeg()

    with TestClient(app) as client:
        r = client.post("/api/auth/login", json={"username": "loadadmin", "password": "LoadPass123!"})
        assert r.status_code == 200
        csrf = r.json()["csrf_token"]
        hdr = {"X-CSRF-Token": csrf}

        # Enable mock print mode & raise rate limit? Wait: rate limit is per-IP (testclient), so 100 sequential/concurrent verifies from 1 IP would hit 25/min rate limit!
        # That proves rate limiting works! For the 100-team load test, use distinct X-Forwarded-For per tablet/team or clear rate_limiter.
        client.put("/api/admin/settings", json={"mock_print_mode": True}, headers=hdr)

        # Issue 100 tickets
        b = client.post("/api/admin/tickets/batches", json={"name": "부하테스트100", "quantity": 100}, headers=hdr).json()
        tickets = client.get(f"/api/admin/tickets?batch_id={b['id']}&page_size=100").json()["items"]
        assert len(tickets) == 100
        frame_id = client.get("/api/kiosk/status").json()["frames"][0]["id"]

        # Register agent
        ag = client.post("/api/admin/agents", json={"name": "LOAD-PC", "device_name": "LOAD-PC"}, headers=hdr).json()
        ag_hdr = {"Authorization": f"Bearer {ag['agent_token']}"}

        stop_poll = threading.Event()
        poll_latencies = []
        poll_errors = []

        def background_pollers():
            while not stop_poll.is_set():
                for fn in (
                    lambda: client.get("/api/admin/dashboard"),
                    lambda: client.get("/api/admin/print-queue"),
                    lambda: client.get("/api/display/status", headers={"X-Display-Token": "load-display-token"}),
                    lambda: client.post(
                        "/api/agent/heartbeat",
                        json={"status": "online", "selected_printer": "CP1500", "printer_status": "connected", "auto_print_enabled": True},
                        headers=ag_hdr,
                    ),
                ):
                    t0 = time.perf_counter()
                    try:
                        resp = fn()
                        if resp.status_code != 200:
                            poll_errors.append(resp.status_code)
                    except Exception as ex:
                        poll_errors.append(str(ex))
                    poll_latencies.append((time.perf_counter() - t0) * 1000)
                time.sleep(0.25)

        poller_thread = threading.Thread(target=background_pollers, daemon=True)
        poller_thread.start()

        composite_ms = []
        order_ms = []
        team_errors = []
        t_start = time.perf_counter()

        for idx, t in enumerate(tickets):
            ip_hdr = {"X-Forwarded-For": f"10.0.0.{(idx % 200) + 1}"}
            rv = client.post("/api/kiosk/tickets/verify", json={"code_or_token": t["capture_code"]}, headers=ip_hdr)
            if rv.status_code != 200:
                team_errors.append(("verify", rv.status_code, rv.text))
                continue
            khdr = {"X-Capture-Session": rv.json()["session_token"]}

            client.post("/api/kiosk/session/recipient", json={"name": f"학생{idx}", "student_id": f"{10100 + idx}", "phone": "01012345678", "consent_agreed": True}, headers=khdr)
            client.post("/api/kiosk/session/frame", json={"frame_id": frame_id}, headers=khdr)
            for slot in range(1, 5):
                client.post("/api/kiosk/session/upload", data={"slot_index": str(slot), "attempt_no": "1"}, files={"file": (f"{slot}.jpg", jpg_bytes, "image/jpeg")}, headers=khdr)

            tc0 = time.perf_counter()
            rfin = client.post("/api/kiosk/session/finalize", headers=khdr)
            composite_ms.append((time.perf_counter() - tc0) * 1000)
            if rfin.status_code != 200:
                team_errors.append(("finalize", rfin.status_code, rfin.text))
                continue

            to0 = time.perf_counter()
            rpo = client.post("/api/kiosk/session/print-order", json={"copies": 2}, headers=khdr)
            order_ms.append((time.perf_counter() - to0) * 1000)
            if rpo.status_code != 200:
                team_errors.append(("order", rpo.status_code, rpo.text))

        total_sec = time.perf_counter() - t_start
        stop_poll.set()
        poller_thread.join(timeout=2)

        dash = client.get("/api/admin/dashboard").json()
        storage_bytes = sum(p.stat().st_size for p in get_settings().storage_path.rglob("*") if p.is_file())
        db_bytes = (Path(_TMP.name) / "loadtest.db").stat().st_size

        print("=== 100-TEAM / 200-PRINT LOAD TEST SUMMARY ===")
        print(f"Total elapsed: {total_sec:.2f}s")
        print(f"Teams completed: {dash['capture']['completed']}/100")
        print(f"Print requested copies: {dash['print']['requested_copies']}/200")
        print(f"Team errors: {len(team_errors)} | Poller errors: {len(poll_errors)}")
        print(f"Composite time (ms): avg={statistics.mean(composite_ms):.1f}, p95={sorted(composite_ms)[int(len(composite_ms)*0.95)]:.1f}, max={max(composite_ms):.1f}")
        print(f"Order tx time (ms): avg={statistics.mean(order_ms):.1f}, p95={sorted(order_ms)[int(len(order_ms)*0.95)]:.1f}")
        print(f"Background poller (ms): count={len(poll_latencies)}, avg={statistics.mean(poll_latencies):.1f}, p95={sorted(poll_latencies)[int(len(poll_latencies)*0.95)]:.1f}")
        print(f"Disk used: storage={storage_bytes / (1024*1024):.2f} MB, sqlite_db={db_bytes / 1024:.1f} KB")
        assert len(team_errors) == 0, team_errors
        assert len(poll_errors) == 0, poll_errors
        assert dash["capture"]["completed"] == 100
        assert dash["print"]["requested_copies"] == 200


if __name__ == "__main__":
    main()
