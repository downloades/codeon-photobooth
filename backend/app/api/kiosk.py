from __future__ import annotations

import json
import re
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import parse_qs, urlparse

from fastapi import APIRouter, Cookie, Depends, File, Form, Header, HTTPException, Request, Response, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import get_db, immediate_tx
from app.core.deps import get_capture_session
from app.core.security import (
    MGMT_NO_RE,
    QUEUE_NO_RE,
    format_phone,
    generate_secure_token,
    hash_token,
    is_valid_capture_code_format,
    normalize_capture_code,
    rate_limiter,
    safe_join,
)
from app.models import (
    CaptureSession,
    CapturedPhoto,
    FinalPhoto,
    Frame,
    InventoryReservation,
    PrintAgent,
    PrintJob,
    PrintJobEvent,
    PrintJobUnit,
    PrintOrder,
    Recipient,
    Ticket,
)
from app.services.audit_service import log_audit, log_error, resolve_errors
from app.services.device_presence import record_device_presence
from app.services.image_service import composite_four_cut, validate_and_save_capture
from app.services.inventory_service import (
    confirm_reservation_for_order,
    get_inventory_summary,
    release_reservation,
    reserve_initial_for_ticket,
)
from app.services.print_readiness import estimate_queue_wait_seconds, get_equipment_readiness
from app.services.settings_service import apply_auto_close_if_due, get_all_settings, get_setting

router = APIRouter(prefix="/api/kiosk", tags=["kiosk"])


def _client_ip(request: Request) -> str:
    xff = request.headers.get("X-Forwarded-For")
    if xff:
        return xff.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _compute_estimated_wait(db: Session, requested_copies: int = 1) -> Optional[int]:
    readiness = get_equipment_readiness(db)
    if not readiness["print_ready"]:
        return None
    pending_sheets = (
        db.query(func.coalesce(func.sum(PrintOrder.requested_copies - PrintOrder.confirmed_copies - PrintOrder.failed_copies), 0))
        .filter(PrintOrder.is_test.is_(False), PrintOrder.is_mock.is_(False), PrintOrder.status.in_(["queued", "preparing", "printing", "needs_check"]))
        .scalar()
        or 0
    )
    return estimate_queue_wait_seconds(db, int(pending_sheets), requested_copies)


class VerifyTicketRequest(BaseModel):
    code_or_token: str = Field(..., min_length=2, max_length=256)
    device_label: Optional[str] = Field(default=None, max_length=64)


class RecipientRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=64)
    student_id: str = Field(..., min_length=2, max_length=32)
    phone: str = Field(..., min_length=8, max_length=32)
    consent_agreed: bool


class FrameSelectRequest(BaseModel):
    frame_id: int


class FinalizeRequest(BaseModel):
    selected_slots: Optional[List[int]] = Field(default=None, min_length=4, max_length=4)


class PrintOrderRequest(BaseModel):
    copies: int = Field(..., ge=1, le=20)


@router.get("/status")
def kiosk_status(request: Request, db: Session = Depends(get_db)):
    record_device_presence("kiosk", request, step=(request.headers.get("x-kiosk-step") or "welcome")[:32])
    apply_auto_close_if_due(db)
    cfg = get_all_settings(db)
    inv = get_inventory_summary(db)
    readiness = get_equipment_readiness(db)
    frames = db.query(Frame).filter(Frame.is_active.is_(True)).order_by(Frame.sort_order.asc(), Frame.id.asc()).all()

    op_status = cfg["operation_status"]
    auto_paused_printer = bool(cfg.get("auto_pause_on_printer_error", False)) and not readiness["printer_ready"]
    can_accept_new = op_status == "accepting" and inv["available_for_new"] >= 1 and not auto_paused_printer
    max_selectable = min(int(cfg["max_print_copies"]), max(1, inv["available_for_new"] + 1))

    return {
        "operation_status": op_status,
        "auto_paused_printer": auto_paused_printer,
        "can_accept_new": can_accept_new,
        "print_ready": readiness["print_ready"],
        "inventory_exhausted": inv["available_for_new"] <= 0,
        "warning_level": inv["warning_level"],
        "max_selectable_copies": max_selectable,
        "event": {
            "event_name": cfg["event_name"],
            "club_name": cfg["club_name"],
            "school_name": cfg["school_name"],
            "site_tab_title": cfg.get("site_tab_title", "코드온 포토부스 | CODEON PHOTOBOOTH"),
            "brand_en_name": cfg.get("brand_en_name", "CODEON PHOTOBOOTH"),
            "brand_ko_title": cfg.get("brand_ko_title", ""),
            "event_date": cfg["event_date"],
            "user_notice": cfg["user_notice"],
            "claim_notice": cfg["claim_notice"],
        },
        "capture": {
            "countdown_seconds": cfg["countdown_seconds"],
            "shot_interval_seconds": cfg["shot_interval_seconds"],
            "sound_enabled": cfg["sound_enabled"],
            "capture_orientation": cfg["capture_orientation"],
            "default_camera_facing": cfg["default_camera_facing"],
            "mirror_preview": cfg["mirror_preview"],
            "capture_shot_count": int(cfg.get("capture_shot_count", 6)),
            "max_retakes": int(cfg.get("max_retakes", 0)),
            "auto_return_seconds": cfg["auto_return_seconds"],
            "idle_timeout_seconds": int(cfg.get("idle_timeout_seconds", 120)),
            "student_id_hint": cfg["student_id_hint"],
            "privacy_notice": cfg["privacy_notice"],
            "consent_version": cfg["consent_version"],
            "retention_days": cfg["retention_days"],
        },
        "print": {
            "default_print_copies": cfg["default_print_copies"],
            "max_print_copies": cfg["max_print_copies"],
            "estimated_seconds_per_sheet": cfg["estimated_seconds_per_sheet"],
        },
        "frames": [
            {
                "id": f.id,
                "name": f.name,
                "slug": f.slug,
                "description": f.description,
                "slots": json.loads(f.slots_json),
                "bg_url": f"/api/kiosk/frames/{f.id}/asset/bg",
                "overlay_url": f"/api/kiosk/frames/{f.id}/asset/overlay" if f.overlay_filename else None,
                "thumb_url": f"/api/kiosk/frames/{f.id}/asset/thumb" if f.thumbnail_filename else None,
            }
            for f in frames
        ],
    }


@router.get("/frames/{frame_id}/asset/{kind}")
def get_frame_asset(frame_id: int, kind: str, db: Session = Depends(get_db)):
    frame = db.query(Frame).filter(Frame.id == frame_id).first()
    if not frame:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="프레임을 찾을 수 없습니다.")
    filename = None
    if kind == "bg":
        filename = frame.bg_filename
    elif kind == "overlay":
        filename = frame.overlay_filename
    elif kind == "thumb":
        filename = frame.thumbnail_filename
    if not filename:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="프레임 이미지를 찾을 수 없습니다.")
    path = safe_join(get_settings().storage_path / "frames", filename)
    if not path.exists() and kind == "thumb" and frame.bg_filename:
        try:
            from app.api.frames import _build_auto_thumbnail
            frames_dir = get_settings().storage_path / "frames"
            bg_path = safe_join(frames_dir, frame.bg_filename)
            if bg_path.exists():
                ov_bytes = None
                if frame.overlay_filename:
                    ov_path = safe_join(frames_dir, frame.overlay_filename)
                    if ov_path.exists():
                        ov_bytes = ov_path.read_bytes()
                path.write_bytes(_build_auto_thumbnail(bg_path.read_bytes(), ov_bytes))
        except Exception:
            pass
    if not path.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="프레임 파일이 존재하지 않습니다.")
    return FileResponse(path, media_type="image/png", headers={"Cache-Control": "public, max-age=300"})


def _extract_qr_token_or_code(raw: str) -> Tuple[Optional[str], Optional[str]]:
    s = raw.strip()
    if s.startswith("http://") or s.startswith("https://"):
        parsed = urlparse(s)
        qs = parse_qs(parsed.query)
        if "t" in qs and qs["t"]:
            return qs["t"][0].strip(), None
    if "?t=" in s:
        return s.split("?t=", 1)[1].split("&", 1)[0].strip(), None
    norm = normalize_capture_code(s)
    if is_valid_capture_code_format(norm):
        return None, norm
    # Could be raw qr_token
    if len(s) >= 20 and " " not in s:
        return s, None
    return None, norm


@router.post("/tickets/verify")
def verify_ticket(
    payload: VerifyTicketRequest,
    request: Request,
    response: Response,
    kiosk_owner: Optional[str] = Cookie(default=None),
    x_capture_session: Optional[str] = Header(default=None),
    db: Session = Depends(get_db),
):
    ip = _client_ip(request)
    allowed, retry = rate_limiter.check(f"ticket_verify:{ip}", limit=25, window_seconds=60)
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"요청이 너무 많습니다. {retry}초 후 다시 시도해주세요.",
        )

    raw = payload.code_or_token.strip()
    upper_raw = raw.upper()

    if MGMT_NO_RE.match(upper_raw):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="티켓 앞면의 촬영 코드를 입력해 주세요.",
        )
    if QUEUE_NO_RE.match(raw):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="공개 대기번호로는 촬영할 수 없습니다. 티켓 앞면의 촬영 코드를 입력해 주세요.",
        )

    qr_token, capture_code = _extract_qr_token_or_code(raw)
    if not qr_token and capture_code and not is_valid_capture_code_format(capture_code):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="촬영 코드는 영문·숫자 8자리(예: A7K4-X9P2)로 입력해 주세요.",
        )

    with immediate_tx(db):
        ticket: Optional[Ticket] = None
        if qr_token:
            ticket = db.query(Ticket).filter(Ticket.qr_token == qr_token).first()
        if not ticket and capture_code:
            ticket = db.query(Ticket).filter(Ticket.capture_code == capture_code).first()

        if not ticket:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="존재하지 않는 촬영 코드입니다. 티켓 앞면을 다시 확인해 주세요.")

        if ticket.status == "used":
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="이미 촬영에 사용한 티켓입니다. 도움이 필요하면 운영진에게 말씀해 주세요.")
        if ticket.status == "void" or ticket.is_claim_only:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="무효 처리되었거나 사용할 수 없는 티켓입니다. 운영진에게 문의해 주세요.")

        existing_cs = db.query(CaptureSession).filter(CaptureSession.ticket_id == ticket.id).first()
        op_status = apply_auto_close_if_due(db)
        now = datetime.now(timezone.utc)

        # If an old session expired without completing, mark expired and release its temp reservation once
        if existing_cs and existing_cs.status not in ("completed", "expired", "aborted"):
            exp = existing_cs.expires_at.replace(tzinfo=timezone.utc) if existing_cs.expires_at.tzinfo is None else existing_cs.expires_at
            if exp <= now:
                existing_cs.status = "expired"
                ticket.capture_status = "not_started"
                release_reservation(db, ticket.id, note="촬영 세션 만료 반환")

        owner_secret = kiosk_owner
        # Allow recovering an active session ONLY if caller owns the session (kiosk_owner cookie or X-Capture-Session)
        if existing_cs and existing_cs.status not in ("completed", "expired", "aborted"):
            owns_by_cookie = bool(kiosk_owner and existing_cs.device_label and existing_cs.device_label == hash_token(kiosk_owner))
            owns_by_header = bool(x_capture_session and existing_cs.session_token_hash == hash_token(x_capture_session))
            if not (owns_by_cookie or owns_by_header):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="다른 기기에서 이미 촬영이 진행 중인 티켓입니다. 기존 기기에서 계속하거나 운영진에게 문의해 주세요.",
                )

            new_raw_session = generate_secure_token(32)
            existing_cs.session_token_hash = hash_token(new_raw_session)
            existing_cs.last_heartbeat_at = now
            existing_cs.expires_at = now + timedelta(minutes=30)
            cs = existing_cs
        else:
            if op_status != "accepting":
                msg = "현재 포토부스가 일시정지 상태입니다." if op_status == "paused" else "오늘 포토부스 촬영 접수가 종료되었습니다."
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=msg)
            if bool(get_setting(db, "auto_pause_on_printer_error", False)) and not get_equipment_readiness(db)["printer_ready"]:
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="프린터 점검 중으로 잠시 신규 촬영 접수가 일시정지되었습니다. 운영진에게 문의해 주세요.")

            reserve_initial_for_ticket(db, ticket.id, qty=1)
            new_raw_session = generate_secure_token(32)
            owner_secret = generate_secure_token(24)
            owner_hash = hash_token(owner_secret)
            if existing_cs:
                # Reuse single-ticket CaptureSession row cleanly after prior abort/expiration
                existing_cs.session_token_hash = hash_token(new_raw_session)
                existing_cs.status = "auth_verified"
                existing_cs.retake_count = 0
                existing_cs.current_attempt = 1
                existing_cs.frame_id = None
                existing_cs.device_label = owner_hash
                existing_cs.last_heartbeat_at = now
                existing_cs.expires_at = now + timedelta(minutes=30)
                cs = existing_cs
            else:
                cs = CaptureSession(
                    ticket_id=ticket.id,
                    session_token_hash=hash_token(new_raw_session),
                    status="auth_verified",
                    retake_count=0,
                    max_retakes=int(get_setting(db, "max_retakes", 0)),
                    current_attempt=1,
                    device_label=owner_hash,
                    expires_at=now + timedelta(minutes=30),
                )
                db.add(cs)
            ticket.capture_status = "in_progress"
            db.flush()

        has_recipient = db.query(Recipient.id).filter(Recipient.ticket_id == ticket.id).first() is not None
        uploaded_slots = [
            p.slot_index
            for p in db.query(CapturedPhoto)
            .filter(CapturedPhoto.session_id == cs.id, CapturedPhoto.attempt_no == cs.current_attempt)
            .order_by(CapturedPhoto.slot_index.asc())
            .all()
        ]
        has_final = db.query(FinalPhoto.id).filter(FinalPhoto.ticket_id == ticket.id).first() is not None

        inv = get_inventory_summary(db)
        res = db.query(InventoryReservation).filter(InventoryReservation.ticket_id == ticket.id).first()
        reserved_for_me = res.reserved_qty if res and res.status in ("temp_reserved", "confirmed_reserved") else 1
        max_print_copies = int(get_setting(db, "max_print_copies", 4))
        max_selectable = min(max_print_copies, reserved_for_me + inv["available_for_new"])

        log_audit(db, actor_type="system", actor_id=None, action="ticket_verified", target_type="ticket", target_id=str(ticket.id), ip_address=ip)

    if owner_secret:
        settings = get_settings()
        response.set_cookie(
            key="kiosk_owner",
            value=owner_secret,
            httponly=True,
            secure=settings.SESSION_COOKIE_SECURE,
            samesite=settings.SESSION_COOKIE_SAMESITE,
            max_age=1800,
            path="/api/kiosk",
        )

    return {
        "session_token": new_raw_session,
        "ticket_id": ticket.id,
        "is_test": ticket.is_test,
        "session_status": cs.status,
        "has_recipient": has_recipient,
        "frame_id": cs.frame_id,
        "retake_count": cs.retake_count,
        "max_retakes": cs.max_retakes,
        "current_attempt": cs.current_attempt,
        "capture_shot_count": int(get_setting(db, "capture_shot_count", 6)),
        "uploaded_slots": uploaded_slots,
        "has_final_photo": has_final,
        "max_selectable_copies": max(1, max_selectable),
    }


@router.get("/session/state")
def get_session_state(
    cs: CaptureSession = Depends(get_capture_session),
    db: Session = Depends(get_db),
):
    ticket = db.query(Ticket).filter(Ticket.id == cs.ticket_id).first()
    has_recipient = db.query(Recipient.id).filter(Recipient.ticket_id == cs.ticket_id).first() is not None
    uploaded_slots = [
        p.slot_index
        for p in db.query(CapturedPhoto)
        .filter(CapturedPhoto.session_id == cs.id, CapturedPhoto.attempt_no == cs.current_attempt)
        .order_by(CapturedPhoto.slot_index.asc())
        .all()
    ]
    has_final = db.query(FinalPhoto.id).filter(FinalPhoto.ticket_id == cs.ticket_id).first() is not None
    inv = get_inventory_summary(db)
    res = db.query(InventoryReservation).filter(InventoryReservation.ticket_id == cs.ticket_id).first()
    reserved_for_me = res.reserved_qty if res and res.status in ("temp_reserved", "confirmed_reserved") else 1
    max_print_copies = int(get_setting(db, "max_print_copies", 4))
    max_selectable = min(max_print_copies, reserved_for_me + inv["available_for_new"])
    return {
        "ticket_id": cs.ticket_id,
        "is_test": bool(ticket.is_test) if ticket else False,
        "session_status": cs.status,
        "has_recipient": has_recipient,
        "frame_id": cs.frame_id,
        "retake_count": cs.retake_count,
        "max_retakes": cs.max_retakes,
        "current_attempt": cs.current_attempt,
        "capture_shot_count": int(get_setting(db, "capture_shot_count", 6)),
        "uploaded_slots": uploaded_slots,
        "has_final_photo": has_final,
        "max_selectable_copies": max(1, max_selectable),
    }


@router.post("/session/recipient")
def save_recipient(
    payload: RecipientRequest,
    cs: CaptureSession = Depends(get_capture_session),
    db: Session = Depends(get_db),
):
    if not payload.consent_agreed:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="개인정보 수집·이용에 동의해야 촬영을 진행할 수 있습니다.")

    name = re.sub(r"\s+", " ", payload.name.strip())
    if not name or not re.match(r"^[가-힣ㄱ-ㅎㅏ-ㅣa-zA-Z\s]+$", name):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="대표 수령인 이름은 한글과 영어만 입력할 수 있습니다.")
    student_id = payload.student_id.strip()
    if not re.match(r"^\d+$", student_id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="학번은 숫자만 입력할 수 있습니다.")
    phone_digits = re.sub(r"\D", "", payload.phone)
    if len(phone_digits) < 9 or len(phone_digits) > 11:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="올바른 전화번호를 입력해주세요.")

    student_regex = get_setting(db, "student_id_regex", r"^\d{4,6}$")
    if student_regex and not re.match(student_regex, student_id):
        hint = get_setting(db, "student_id_hint", "학번 형식을 확인해주세요.")
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"학번 형식이 올바르지 않습니다. ({hint})")

    formatted_phone = format_phone(phone_digits)
    consent_version = str(get_setting(db, "consent_version", "2026.1"))
    retention_days = int(get_setting(db, "retention_days", 16))
    now = datetime.now(timezone.utc)
    retention_until = now + timedelta(days=retention_days)

    existing = db.query(Recipient).filter(Recipient.ticket_id == cs.ticket_id).first()
    if existing:
        existing.name = name
        existing.student_id = student_id
        existing.phone = formatted_phone
        existing.consent_agreed = True
        existing.consent_version = consent_version
        existing.consent_at = now
        existing.retention_until = retention_until
    else:
        db.add(
            Recipient(
                ticket_id=cs.ticket_id,
                name=name,
                student_id=student_id,
                phone=formatted_phone,
                consent_agreed=True,
                consent_version=consent_version,
                consent_at=now,
                retention_until=retention_until,
            )
        )

    if cs.status == "auth_verified":
        cs.status = "recipient_saved"
    cs.last_heartbeat_at = now
    db.commit()
    return {"ok": True, "session_status": cs.status}


@router.post("/session/frame")
def select_frame(
    payload: FrameSelectRequest,
    cs: CaptureSession = Depends(get_capture_session),
    db: Session = Depends(get_db),
):
    frame = db.query(Frame).filter(Frame.id == payload.frame_id, Frame.is_active.is_(True)).first()
    if not frame:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="선택한 프레임을 사용할 수 없습니다.")
    cs.frame_id = frame.id
    if cs.status in ("auth_verified", "recipient_saved"):
        cs.status = "frame_selected"
    cs.last_heartbeat_at = datetime.now(timezone.utc)
    db.commit()
    return {"ok": True, "frame_id": frame.id, "session_status": cs.status}


@router.post("/session/upload")
async def upload_capture_photo(
    slot_index: int = Form(..., ge=1, le=20),
    attempt_no: int = Form(..., ge=1, le=10),
    file: UploadFile = File(...),
    cs: CaptureSession = Depends(get_capture_session),
    db: Session = Depends(get_db),
):
    if attempt_no != cs.current_attempt:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="현재 촬영 회차와 일치하지 않습니다.")

    raw_bytes = await file.read()
    rel_path = f"captures/ticket_{cs.ticket_id}/attempt_{attempt_no}_slot_{slot_index}.jpg"
    dest_path = safe_join(get_settings().storage_path, rel_path)

    try:
        w, h, sha = validate_and_save_capture(raw_bytes, dest_path)
    except HTTPException as exc:
        log_error(db, source="upload", code="UPLOAD_INVALID", message=str(exc.detail), ticket_id=cs.ticket_id)
        db.commit()
        raise
    resolve_errors(db, source="upload")

    existing = (
        db.query(CapturedPhoto)
        .filter(
            CapturedPhoto.session_id == cs.id,
            CapturedPhoto.attempt_no == attempt_no,
            CapturedPhoto.slot_index == slot_index,
        )
        .first()
    )
    if existing:
        existing.file_path = rel_path
        existing.width = w
        existing.height = h
        existing.sha256 = sha
        existing.is_selected = True
    else:
        db.add(
            CapturedPhoto(
                session_id=cs.id,
                attempt_no=attempt_no,
                slot_index=slot_index,
                file_path=rel_path,
                width=w,
                height=h,
                sha256=sha,
                is_selected=True,
            )
        )

    cs.status = "capturing"
    cs.last_heartbeat_at = datetime.now(timezone.utc)
    db.commit()
    return {"ok": True, "slot_index": slot_index, "attempt_no": attempt_no, "width": w, "height": h}


@router.post("/session/retake")
def request_retake(
    cs: CaptureSession = Depends(get_capture_session),
    db: Session = Depends(get_db),
):
    with immediate_tx(db):
        locked_cs = db.query(CaptureSession).filter(CaptureSession.id == cs.id).first()
        if not locked_cs:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="세션을 찾을 수 없습니다.")
        if locked_cs.retake_count >= locked_cs.max_retakes:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="재촬영은 최대 1회까지만 가능합니다.")

        # Mark previous attempt photos unselected
        db.query(CapturedPhoto).filter(
            CapturedPhoto.session_id == locked_cs.id,
            CapturedPhoto.attempt_no == locked_cs.current_attempt,
        ).update({"is_selected": False})

        locked_cs.retake_count += 1
        locked_cs.current_attempt += 1
        locked_cs.status = "capturing"
        locked_cs.last_heartbeat_at = datetime.now(timezone.utc)

        # Remove previous final photo if existed
        prev_final = db.query(FinalPhoto).filter(FinalPhoto.ticket_id == locked_cs.ticket_id).first()
        if prev_final:
            db.delete(prev_final)

        log_audit(db, actor_type="system", actor_id=None, action="capture_retake", target_type="ticket", target_id=str(locked_cs.ticket_id))

    return {
        "ok": True,
        "retake_count": locked_cs.retake_count,
        "max_retakes": locked_cs.max_retakes,
        "current_attempt": locked_cs.current_attempt,
    }


@router.get("/session/photos/{slot_index}")
def get_captured_photo(
    slot_index: int,
    cs: CaptureSession = Depends(get_capture_session),
    db: Session = Depends(get_db),
):
    photo = (
        db.query(CapturedPhoto)
        .filter(
            CapturedPhoto.session_id == cs.id,
            CapturedPhoto.attempt_no == cs.current_attempt,
            CapturedPhoto.slot_index == slot_index,
        )
        .first()
    )
    if not photo:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="촬영된 사진을 찾을 수 없습니다.")
    path = safe_join(get_settings().storage_path, photo.file_path)
    if not path.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="사진 파일이 존재하지 않습니다.")
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@router.post("/session/finalize")
def finalize_capture(
    payload: Optional[FinalizeRequest] = None,
    cs: CaptureSession = Depends(get_capture_session),
    db: Session = Depends(get_db),
):
    if not cs.frame_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="프레임이 선택되지 않았습니다.")
    frame = db.query(Frame).filter(Frame.id == cs.frame_id).first()
    if not frame:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="프레임을 찾을 수 없습니다.")

    photos = (
        db.query(CapturedPhoto)
        .filter(CapturedPhoto.session_id == cs.id, CapturedPhoto.attempt_no == cs.current_attempt)
        .order_by(CapturedPhoto.slot_index.asc())
        .all()
    )
    photo_by_slot = {p.slot_index: p for p in photos}

    if payload and payload.selected_slots is not None:
        chosen_slots = payload.selected_slots
        if len(chosen_slots) != 4 or len(set(chosen_slots)) != 4:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="서로 다른 4개의 사진을 선택해야 합니다.")
        selected_photos: List[CapturedPhoto] = []
        for s_idx in chosen_slots:
            if s_idx not in photo_by_slot:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"{s_idx}번 촬영 사진을 찾을 수 없습니다.")
            selected_photos.append(photo_by_slot[s_idx])
    else:
        if len(photos) < 4:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="4컷의 사진이 모두 업로드되지 않았습니다.")
        selected_photos = photos[:4]

    chosen_set = {p.slot_index for p in selected_photos}
    for p in photos:
        p.is_selected = p.slot_index in chosen_set

    storage = get_settings().storage_path
    photo_paths = [safe_join(storage, p.file_path) for p in selected_photos]
    final_rel = f"finals/ticket_{cs.ticket_id}.jpg"
    final_dest = safe_join(storage, final_rel)

    try:
        w, h, sha, fsize = composite_four_cut(frame, photo_paths, final_dest)
    except HTTPException:
        raise
    except Exception as exc:
        log_error(db, source="composite", code="COMPOSITE_FAILED", message=f"이미지 합성 실패: {exc}", ticket_id=cs.ticket_id)
        db.commit()
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="사진 합성에 실패했습니다.")
    resolve_errors(db, source="composite")

    existing = db.query(FinalPhoto).filter(FinalPhoto.ticket_id == cs.ticket_id).first()
    if existing:
        existing.frame_id = frame.id
        existing.file_path = final_rel
        existing.width = w
        existing.height = h
        existing.sha256 = sha
        existing.file_size = fsize
    else:
        db.add(
            FinalPhoto(
                ticket_id=cs.ticket_id,
                session_id=cs.id,
                frame_id=frame.id,
                file_path=final_rel,
                width=w,
                height=h,
                sha256=sha,
                file_size=fsize,
            )
        )

    cs.status = "reviewing"
    cs.last_heartbeat_at = datetime.now(timezone.utc)
    db.commit()

    return {
        "ok": True,
        "session_status": cs.status,
        "retake_count": cs.retake_count,
        "max_retakes": cs.max_retakes,
        "can_retake": cs.retake_count < cs.max_retakes,
    }


@router.get("/session/preview")
def preview_final_photo(
    cs: CaptureSession = Depends(get_capture_session),
    db: Session = Depends(get_db),
):
    fp = db.query(FinalPhoto).filter(FinalPhoto.ticket_id == cs.ticket_id).first()
    if not fp:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="합성된 사진이 없습니다.")
    path = safe_join(get_settings().storage_path, fp.file_path)
    if not path.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="사진 파일을 찾을 수 없습니다.")
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@router.post("/session/print-order")
def submit_print_order(
    payload: PrintOrderRequest,
    cs: CaptureSession = Depends(get_capture_session),
    db: Session = Depends(get_db),
):
    with immediate_tx(db):
        ticket = db.query(Ticket).filter(Ticket.id == cs.ticket_id).first()
        if not ticket:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="티켓을 찾을 수 없습니다.")

        # Idempotent check if already ordered
        existing_order = db.query(PrintOrder).filter(PrintOrder.ticket_id == ticket.id).first()
        if existing_order:
            return {
                "ok": True,
                "display_queue_no": ticket.display_queue_no,
                "requested_copies": existing_order.requested_copies,
                "estimated_wait_seconds": _compute_estimated_wait(db, 0),
                "is_mock": existing_order.is_mock,
            }

        if ticket.status != "normal":
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="이미 사용되었거나 무효화된 티켓입니다.")

        recipient = db.query(Recipient).filter(Recipient.ticket_id == ticket.id).first()
        if not recipient:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="대표 수령인 정보가 입력되지 않았습니다.")

        final_photo = db.query(FinalPhoto).filter(FinalPhoto.ticket_id == ticket.id).first()
        if not final_photo:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="최종 합성 사진이 생성되지 않았습니다.")

        max_copies = int(get_setting(db, "max_print_copies", 4))
        if payload.copies < 1 or payload.copies > max_copies:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"인화 매수는 1장부터 {max_copies}장까지 선택 가능합니다.")

        confirm_reservation_for_order(db, ticket.id, payload.copies)

        mgmt_num = None
        if ticket.management_no and ticket.management_no.startswith("TK-"):
            try:
                mgmt_num = int(ticket.management_no.split("-", 1)[1])
            except ValueError:
                mgmt_num = None

        if mgmt_num is not None:
            next_q = mgmt_num
        else:
            max_q = db.query(func.coalesce(func.max(Ticket.queue_number), 0)).scalar() or 0
            next_q = int(max_q) + 1
        display_q = f"{next_q:04d}번"

        now = datetime.now(timezone.utc)
        ticket.queue_number = next_q
        ticket.display_queue_no = display_q
        ticket.status = "used"
        ticket.capture_status = "completed"
        ticket.used_at = now

        locked_cs = db.query(CaptureSession).filter(CaptureSession.id == cs.id).first()
        if locked_cs:
            locked_cs.status = "completed"

        is_mock = bool(get_setting(db, "mock_print_mode", False))
        order = PrintOrder(
            ticket_id=ticket.id,
            final_photo_id=final_photo.id,
            requested_copies=payload.copies,
            status="queued",
            is_mock=is_mock,
            is_test=ticket.is_test,
        )
        db.add(order)
        db.flush()

        job = PrintJob(
            order_id=order.id,
            job_type="auto",
            copies_requested=payload.copies,
            status="queued",
        )
        db.add(job)
        db.flush()

        for idx in range(1, payload.copies + 1):
            db.add(
                PrintJobUnit(
                    job_id=job.id,
                    unit_index=idx,
                    unit_uid=f"job{job.id}-u{idx}-{uuid.uuid4().hex[:8]}",
                    status="pending",
                )
            )
        db.add(PrintJobEvent(job_id=job.id, event_type="created", message=f"인화 대기열 자동 등록 ({payload.copies}매)"))

        log_audit(
            db,
            actor_type="system",
            actor_id=None,
            action="print_order_created",
            target_type="ticket",
            target_id=str(ticket.id),
            detail={"queue_no": display_q, "copies": payload.copies, "is_mock": is_mock},
        )

    return {
        "ok": True,
        "display_queue_no": display_q,
        "requested_copies": payload.copies,
        "estimated_wait_seconds": _compute_estimated_wait(db, payload.copies),
        "is_mock": is_mock,
    }


@router.post("/session/heartbeat")
def session_heartbeat(
    cs: CaptureSession = Depends(get_capture_session),
    db: Session = Depends(get_db),
):
    cs.last_heartbeat_at = datetime.now(timezone.utc)
    cs.expires_at = datetime.now(timezone.utc) + timedelta(minutes=30)
    db.commit()
    return {"ok": True}


@router.post("/session/abort")
def abort_session(
    response: Response,
    cs: CaptureSession = Depends(get_capture_session),
    db: Session = Depends(get_db),
):
    with immediate_tx(db):
        locked_cs = db.query(CaptureSession).filter(CaptureSession.id == cs.id).first()
        if locked_cs and locked_cs.status != "completed":
            locked_cs.status = "aborted"
            ticket = db.query(Ticket).filter(Ticket.id == locked_cs.ticket_id).first()
            if ticket and ticket.status == "normal":
                ticket.capture_status = "not_started"
                release_reservation(db, ticket.id, note="사용자 촬영 취소 반환")
    response.delete_cookie("kiosk_owner", path="/api/kiosk")
    return {"ok": True}
