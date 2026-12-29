"""Recover frames, tickets, capture sessions, cut photos, and final photos from storage/ into DB."""
from __future__ import annotations

import hashlib
import json
import re
import secrets
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image

from app.core.config import get_settings
from app.core.database import Base, SessionLocal, engine
from app.models import CaptureSession, CapturedPhoto, FinalPhoto, Frame, Ticket, TicketBatch
from app.services.bootstrap_service import DEFAULT_SLOTS


def main() -> None:
    Base.metadata.create_all(bind=engine)
    storage = get_settings().storage_path
    frames_dir = storage / "frames"
    finals_dir = storage / "finals"
    captures_dir = storage / "captures"

    restored_frames = 0
    restored_tickets = 0
    restored_cuts = 0

    with SessionLocal() as db:
        # 1. Restore frames
        next_order = (db.query(Frame).count() or 0) + 1
        for bg in sorted(frames_dir.glob("*_bg.png")):
            slug = bg.name[:-7]
            if db.query(Frame).filter(Frame.slug == slug).first():
                continue
            ov = frames_dir / f"{slug}_overlay.png"
            th = frames_dir / f"{slug}_thumb.png"
            db.add(
                Frame(
                    name=slug,
                    slug=slug,
                    bg_filename=bg.name,
                    overlay_filename=ov.name if ov.exists() else None,
                    thumbnail_filename=th.name if th.exists() else None,
                    slots_json=json.dumps(DEFAULT_SLOTS),
                    is_active=True,
                    sort_order=next_order,
                )
            )
            next_order += 1
            restored_frames += 1
        db.flush()

        # 2. Gather ticket IDs from both finals/ and captures/
        ticket_ids: set[int] = set()
        if finals_dir.exists():
            for fp in finals_dir.glob("ticket_*.jpg"):
                m = re.match(r"ticket_(\d+)\.jpg$", fp.name)
                if m:
                    ticket_ids.add(int(m.group(1)))
        if captures_dir.exists():
            for cp_dir in captures_dir.iterdir():
                if cp_dir.is_dir():
                    m = re.match(r"ticket_(\d+)$", cp_dir.name)
                    if m:
                        ticket_ids.add(int(m.group(1)))

        batch = db.query(TicketBatch).filter(TicketBatch.name == "복구 티켓 배치").first()
        if not batch:
            batch = TicketBatch(name="복구 티켓 배치", quantity=0, is_test=False)
            db.add(batch)
            db.flush()

        for tid in sorted(ticket_ids):
            fp = finals_dir / f"ticket_{tid}.jpg"
            cap_dir = captures_dir / f"ticket_{tid}"
            ref_path = fp if fp.exists() else next(cap_dir.glob("*.jpg"), None) if cap_dir.exists() else None
            mtime = (
                datetime.fromtimestamp(ref_path.stat().st_mtime, tz=timezone.utc)
                if ref_path
                else datetime.now(timezone.utc)
            )

            ticket = db.query(Ticket).filter(Ticket.id == tid).first()
            if not ticket:
                ticket = Ticket(
                    id=tid,
                    batch_id=batch.id,
                    qr_token=secrets.token_urlsafe(18),
                    capture_code=f"RC{tid:06d}",
                    management_no=f"TK-{tid:04d}",
                    status="used" if fp.exists() else "normal",
                    distribution_status="distributed" if fp.exists() else "undistributed",
                    capture_status="completed" if fp.exists() else "needs_check",
                    used_at=mtime if fp.exists() else None,
                    created_at=mtime,
                )
                db.add(ticket)
                db.flush()
                restored_tickets += 1

            cs = db.query(CaptureSession).filter(CaptureSession.ticket_id == ticket.id).first()
            if not cs:
                cs = CaptureSession(
                    ticket_id=ticket.id,
                    session_token_hash=hashlib.sha256(secrets.token_bytes(24)).hexdigest(),
                    status="completed" if fp.exists() else "capturing",
                    last_heartbeat_at=mtime,
                    expires_at=mtime,
                    created_at=mtime,
                )
                db.add(cs)
                db.flush()

            # 3. Restore cut photos (captures/ticket_{tid}/attempt_X_slot_Y.jpg)
            if cap_dir.exists():
                cut_files = sorted(cap_dir.glob("*.jpg"))
                parsed_cuts: list[tuple[int, int, Path]] = []
                max_attempt = 1
                for idx, cf in enumerate(cut_files, start=1):
                    cm = re.match(r"attempt_(\d+)_slot_(\d+)\.jpg$", cf.name)
                    if cm:
                        att, slot = int(cm.group(1)), int(cm.group(2))
                    else:
                        att, slot = 1, idx
                    max_attempt = max(max_attempt, att)
                    parsed_cuts.append((att, slot, cf))

                for att, slot, cf in parsed_cuts:
                    exists_cut = (
                        db.query(CapturedPhoto)
                        .filter(
                            CapturedPhoto.session_id == cs.id,
                            CapturedPhoto.attempt_no == att,
                            CapturedPhoto.slot_index == slot,
                        )
                        .first()
                    )
                    if exists_cut:
                        continue
                    raw_c = cf.read_bytes()
                    with Image.open(cf) as im_c:
                        cw, ch = im_c.size
                    c_mtime = datetime.fromtimestamp(cf.stat().st_mtime, tz=timezone.utc)
                    db.add(
                        CapturedPhoto(
                            session_id=cs.id,
                            attempt_no=att,
                            slot_index=slot,
                            file_path=f"captures/ticket_{tid}/{cf.name}",
                            width=cw,
                            height=ch,
                            sha256=hashlib.sha256(raw_c).hexdigest(),
                            is_selected=(att == max_attempt),
                            created_at=c_mtime,
                        )
                    )
                    restored_cuts += 1

            # 4. Restore final photo
            if fp.exists() and not db.query(FinalPhoto).filter(FinalPhoto.ticket_id == ticket.id).first():
                raw_f = fp.read_bytes()
                with Image.open(fp) as im_f:
                    fw, fh = im_f.size
                db.add(
                    FinalPhoto(
                        ticket_id=ticket.id,
                        session_id=cs.id,
                        file_path=f"finals/{fp.name}",
                        width=fw,
                        height=fh,
                        sha256=hashlib.sha256(raw_f).hexdigest(),
                        file_size=len(raw_f),
                        created_at=mtime,
                    )
                )

        batch.quantity = max(batch.quantity, restored_tickets)
        db.commit()

    print(f"복구 완료: 프레임 {restored_frames}종 / 티켓 {restored_tickets}건 / 컷별 원본 {restored_cuts}장")


if __name__ == "__main__":
    main()
