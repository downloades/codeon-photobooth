from __future__ import annotations

import hashlib
import hmac
import io
import json
import re
import time
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from threading import Lock
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import FileResponse
from PIL import Image
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session, joinedload

from app.core.config import get_settings
from app.core.database import get_db
from app.core.deps import get_current_admin
from app.core.security import iso_utc, safe_join
from app.models import Admin, AdminSession, Inquiry, InquiryMessage, Recipient, Ticket
from app.services.audit_service import log_audit
from app.services.email_service import send_admin_inquiry_alert_email, send_inquiry_reply_email
from app.services.settings_service import get_setting

router = APIRouter(tags=["inquiry"])

_MAX_ATTACHMENTS = 3
_MAX_FILE_BYTES = 10 * 1024 * 1024  # 10 MB per file
_ALLOWED_IMAGE_FORMATS = {"PNG": "png", "JPEG": "jpg", "WEBP": "webp"}
_ALLOWED_DOC_EXTS = {"pdf", "txt", "hwp", "hwpx", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv"}

# Rate limit by client_uuid or target student identity — NEVER by IP (school NAT safe)
_RATE_LOCK = Lock()
_FAILED_ATTEMPTS: Dict[str, List[float]] = defaultdict(list)
_BLOCKED_UNTIL: Dict[str, float] = {}
_MAX_FAILS = 5
_WINDOW_SEC = 60.0
_COOLDOWN_SEC = 60.0


def _normalize_phone(raw: str) -> str:
    return re.sub(r"\D", "", raw or "")


def _rate_key(client_uuid: Optional[str], student_id: str = "", phone_digits: str = "") -> str:
    u = (client_uuid or "").strip()
    if u and u != "unknown":
        return f"uuid:{u}"
    return f"student:{student_id.strip()}:{phone_digits}"


def _check_rate_limit(key: str) -> None:
    now = time.time()
    with _RATE_LOCK:
        blocked = _BLOCKED_UNTIL.get(key, 0.0)
        if blocked > now:
            left = max(1, int(blocked - now) + 1)
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"조회 시도가 너무 많습니다. {left}초 후 다시 시도해 주세요.",
            )
        if key in _BLOCKED_UNTIL and blocked <= now:
            _BLOCKED_UNTIL.pop(key, None)


def _record_lookup_result(key: str, success: bool) -> None:
    now = time.time()
    with _RATE_LOCK:
        if success:
            _FAILED_ATTEMPTS.pop(key, None)
            _BLOCKED_UNTIL.pop(key, None)
            return
        recent = [ts for ts in _FAILED_ATTEMPTS.get(key, []) if now - ts <= _WINDOW_SEC]
        recent.append(now)
        _FAILED_ATTEMPTS[key] = recent
        if len(recent) >= _MAX_FAILS:
            _BLOCKED_UNTIL[key] = now + _COOLDOWN_SEC
            _FAILED_ATTEMPTS.pop(key, None)


def _sign_attachment_token(inquiry_id: int, filename: str, exp: int) -> str:
    secret = get_settings().SECRET_KEY.encode("utf-8")
    msg = f"inq:{inquiry_id}:{filename}:{exp}".encode("utf-8")
    sig = hmac.new(secret, msg, hashlib.sha256).hexdigest()
    return f"{exp}.{sig}"


def _verify_attachment_token(inquiry_id: int, filename: str, token: str) -> bool:
    try:
        exp_str, sig = token.split(".", 1)
        exp = int(exp_str)
    except Exception:
        return False
    if exp < int(time.time()):
        return False
    expected = _sign_attachment_token(inquiry_id, filename, exp).split(".", 1)[1]
    return hmac.compare_digest(sig, expected)


def _attachment_url(inquiry_id: int, filename: str) -> str:
    exp = int(time.time()) + 3600 * 12
    tok = _sign_attachment_token(inquiry_id, filename, exp)
    return f"/api/inquiry/attachments/{inquiry_id}/{filename}?token={tok}"


async def _save_inquiry_attachments(inquiry_no: str, files: List[UploadFile]) -> List[Dict[str, Any]]:
    valid_files = [f for f in files if f and f.filename]
    if len(valid_files) > _MAX_ATTACHMENTS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"첨부파일은 최대 {_MAX_ATTACHMENTS}개까지 업로드할 수 있습니다.",
        )

    saved: List[Dict[str, Any]] = []
    base_dir = get_settings().storage_path / "inquiries" / inquiry_no
    for f in valid_files:
        raw = await f.read()
        if len(raw) == 0:
            continue
        if len(raw) > _MAX_FILE_BYTES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"파일 '{f.filename}'의 크기가 10MB를 초과합니다.",
            )
        raw_ext = (f.filename or "").rsplit(".", 1)[-1].lower() if "." in (f.filename or "") else ""
        ext: Optional[str] = None
        if raw_ext in _ALLOWED_DOC_EXTS:
            ext = raw_ext
        else:
            try:
                with Image.open(io.BytesIO(raw)) as img:
                    fmt = (img.format or "").upper()
                    img.verify()
                ext = _ALLOWED_IMAGE_FORMATS.get(fmt)
            except Exception:
                ext = None

        if not ext:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"파일 '{f.filename}': 이미지(PNG/JPG/WEBP) 또는 문서(PDF/HWP/DOCX/XLSX/PPTX/TXT)만 첨부할 수 있습니다.",
            )
        base_dir.mkdir(parents=True, exist_ok=True)
        stored_name = f"{uuid.uuid4().hex[:16]}.{ext}"
        safe_join(base_dir, stored_name).write_bytes(raw)
        saved.append(
            {
                "filename": stored_name,
                "original_name": (f.filename or stored_name)[:120],
                "size": len(raw),
            }
        )
    return saved


def _serialize_message(inquiry_id: int, msg: InquiryMessage) -> Dict[str, Any]:
    raw_atts: List[Dict[str, Any]] = []
    if msg.attachments_json:
        try:
            parsed = json.loads(msg.attachments_json)
            if isinstance(parsed, list):
                raw_atts = parsed
        except Exception:
            raw_atts = []
    attachments = [
        {
            "filename": a["filename"],
            "original_name": a.get("original_name") or a["filename"],
            "size": a.get("size", 0),
            "url": _attachment_url(inquiry_id, a["filename"]),
        }
        for a in raw_atts
        if isinstance(a, dict) and a.get("filename")
    ]
    return {
        "id": msg.id,
        "sender_type": msg.sender_type,
        "sender_name": msg.sender_name,
        "body": msg.body,
        "attachments": attachments,
        "created_at": iso_utc(msg.created_at),
    }


def _serialize_inquiry(inq: Inquiry, include_messages: bool = True) -> Dict[str, Any]:
    out: Dict[str, Any] = {
        "id": inq.id,
        "inquiry_no": inq.inquiry_no,
        "category": inq.category,
        "name": inq.name,
        "student_id": inq.student_id,
        "phone": inq.phone,
        "email": inq.email,
        "title": inq.title,
        "status": inq.status,
        "student_has_unread": inq.student_has_unread,
        "last_admin_reply_at": iso_utc(inq.last_admin_reply_at),
        "created_at": iso_utc(inq.created_at),
        "updated_at": iso_utc(inq.updated_at),
        "message_count": len(inq.messages) if inq.messages is not None else 0,
    }
    if include_messages:
        out["messages"] = [_serialize_message(inq.id, m) for m in (inq.messages or [])]
    return out


_CATEGORY_LABELS = {
    "photo_lookup": "사진이 조회되지 않아요",
    "wrong_photo": "다른 사람 사진이 나왔어요",
    "print_issue": "인화·수령 관련 문의",
    "etc": "기타 문의",
}


def _generate_inquiry_no(db: Session) -> str:
    max_id = db.query(func.max(Inquiry.id)).scalar() or 0
    return f"INQ-{int(max_id) + 1:04d}"


# ---------------- Student / Public Inquiry Endpoints ----------------


@router.get("/api/inquiry/badge")
def inquiry_badge(
    request: Request,
    client_uuid: Optional[str] = Query(default=None, max_length=64),
    db: Session = Depends(get_db),
):
    u = (client_uuid or request.headers.get("x-client-uuid") or "").strip()
    if not u or u == "unknown":
        return {"total_count": 0, "unread_count": 0}
    rows = db.query(Inquiry).filter(Inquiry.client_uuid == u).all()
    unread = sum(1 for r in rows if r.student_has_unread)
    return {"total_count": len(rows), "unread_count": unread}


@router.post("/api/inquiry")
async def create_inquiry(
    request: Request,
    category: str = Form("photo_lookup"),
    name: str = Form(...),
    student_id: str = Form(...),
    phone: str = Form(...),
    email: str = Form(...),
    title: str = Form(...),
    body: str = Form(...),
    client_uuid: Optional[str] = Form(default=None),
    files: List[UploadFile] = File(default_factory=list),
    db: Session = Depends(get_db),
):
    clean_name = name.strip()
    clean_sid = student_id.strip()
    clean_phone = phone.strip()
    phone_digits = _normalize_phone(clean_phone)
    clean_email = email.strip()
    clean_title = title.strip()
    clean_body = body.strip()
    clean_cat = (category or "photo_lookup").strip()[:40]
    u = (client_uuid or request.headers.get("x-client-uuid") or "").strip()[:64] or None

    if len(clean_name) < 2 or len(clean_name) > 20:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="이름을 2~20자 이내로 입력해 주세요.")
    if not re.match(r"^\d{5}$", clean_sid):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="학번은 5자리 숫자로 입력해 주세요.")
    if len(phone_digits) < 10 or len(phone_digits) > 11:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="전화번호를 정확히 입력해 주세요.")
    if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", clean_email):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="답변을 받을 이메일 주소를 정확히 입력해 주세요.")
    if not clean_title or len(clean_title) > 80:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="제목은 1~80자 이내로 입력해 주세요.")
    if not clean_body or len(clean_body) > 1500:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="내용은 1~1500자 이내로 입력해 주세요.")

    inq_no = _generate_inquiry_no(db)
    saved_atts = await _save_inquiry_attachments(inq_no, files)

    now = datetime.now(timezone.utc)
    inq = Inquiry(
        inquiry_no=inq_no,
        category=clean_cat,
        name=clean_name,
        student_id=clean_sid,
        phone=clean_phone,
        phone_digits=phone_digits,
        email=clean_email,
        title=clean_title,
        status="pending",
        client_uuid=u,
        student_has_unread=False,
        created_at=now,
        updated_at=now,
    )
    db.add(inq)
    db.flush()

    msg = InquiryMessage(
        inquiry_id=inq.id,
        sender_type="student",
        sender_name=clean_name,
        body=clean_body,
        attachments_json=json.dumps(saved_atts, ensure_ascii=False) if saved_atts else None,
        created_at=now,
    )
    db.add(msg)
    log_audit(db, actor_type="student", actor_id=clean_sid, action="inquiry_created", target_type="inquiry", target_id=inq_no)
    db.commit()

    club_name = str(get_setting(db, "club_name", "코드온") or "코드온")
    send_admin_inquiry_alert_email(
        inquiry_no=inq_no,
        category_label=_CATEGORY_LABELS.get(clean_cat, clean_cat),
        student_name=clean_name,
        student_id=clean_sid,
        student_email=clean_email,
        inquiry_title=clean_title,
        message_body=clean_body,
        is_followup=False,
        club_name=club_name,
    )

    db.refresh(inq)
    _ = inq.messages
    return {"ok": True, "inquiry": _serialize_inquiry(inq, include_messages=True)}


class InquiryLookupRequest(BaseModel):
    name: Optional[str] = Field(default=None, max_length=60)
    student_id: Optional[str] = Field(default=None, max_length=32)
    phone: Optional[str] = Field(default=None, max_length=32)
    client_uuid: Optional[str] = Field(default=None, max_length=64)
    mark_read: bool = True


@router.post("/api/inquiry/lookup")
def lookup_inquiries(
    payload: InquiryLookupRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    u = (payload.client_uuid or request.headers.get("x-client-uuid") or "").strip()
    has_identity = bool((payload.name or "").strip() or (payload.student_id or "").strip() or (payload.phone or "").strip())

    if has_identity:
        name = (payload.name or "").strip()
        sid = (payload.student_id or "").strip()
        phone_digits = _normalize_phone(payload.phone or "")
        if not name or not sid or len(phone_digits) < 4:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="이름, 학번, 전화번호를 모두 입력해 주세요.")

        rkey = _rate_key(u, sid, phone_digits)
        _check_rate_limit(rkey)

        rows = (
            db.query(Inquiry)
            .options(joinedload(Inquiry.messages))
            .filter(Inquiry.student_id == sid, Inquiry.phone_digits == phone_digits)
            .order_by(Inquiry.updated_at.desc(), Inquiry.id.desc())
            .all()
        )
        matched = [r for r in rows if r.name.strip().lower() == name.lower()]
        _record_lookup_result(rkey, len(matched) > 0)
    else:
        if not u or u == "unknown":
            return {"items": []}
        matched = (
            db.query(Inquiry)
            .options(joinedload(Inquiry.messages))
            .filter(Inquiry.client_uuid == u)
            .order_by(Inquiry.updated_at.desc(), Inquiry.id.desc())
            .all()
        )

    if payload.mark_read and matched:
        changed = False
        for m in matched:
            if m.student_has_unread:
                m.student_has_unread = False
                changed = True
        if changed:
            db.commit()

    return {"items": [_serialize_inquiry(m, include_messages=True) for m in matched]}


@router.post("/api/inquiry/{inquiry_id}/reply")
async def student_reply_inquiry(
    inquiry_id: int,
    request: Request,
    body: str = Form(...),
    name: Optional[str] = Form(default=None),
    student_id: Optional[str] = Form(default=None),
    phone: Optional[str] = Form(default=None),
    client_uuid: Optional[str] = Form(default=None),
    files: List[UploadFile] = File(default_factory=list),
    db: Session = Depends(get_db),
):
    inq = db.query(Inquiry).options(joinedload(Inquiry.messages)).filter(Inquiry.id == inquiry_id).first()
    if not inq:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="문의 내역을 찾을 수 없습니다.")
    if inq.status == "closed":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="종료된 문의에는 추가 답변을 남길 수 없습니다.")

    u = (client_uuid or request.headers.get("x-client-uuid") or "").strip()
    uuid_ok = bool(u and inq.client_uuid and u == inq.client_uuid)
    id_ok = (
        (name or "").strip().lower() == inq.name.strip().lower()
        and (student_id or "").strip() == inq.student_id
        and _normalize_phone(phone or "") == inq.phone_digits
    )
    if not (uuid_ok or id_ok):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="본인 확인에 실패했습니다.")

    clean_body = body.strip()
    if not clean_body or len(clean_body) > 1500:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="내용은 1~1500자 이내로 입력해 주세요.")

    saved_atts = await _save_inquiry_attachments(inq.inquiry_no, files)
    now = datetime.now(timezone.utc)
    msg = InquiryMessage(
        inquiry_id=inq.id,
        sender_type="student",
        sender_name=inq.name,
        body=clean_body,
        attachments_json=json.dumps(saved_atts, ensure_ascii=False) if saved_atts else None,
        created_at=now,
    )
    db.add(msg)
    inq.status = "pending"
    inq.student_has_unread = False
    inq.updated_at = now
    db.commit()

    club_name = str(get_setting(db, "club_name", "코드온") or "코드온")
    send_admin_inquiry_alert_email(
        inquiry_no=inq.inquiry_no,
        category_label=_CATEGORY_LABELS.get(inq.category, inq.category),
        student_name=inq.name,
        student_id=inq.student_id,
        student_email=inq.email,
        inquiry_title=inq.title,
        message_body=clean_body,
        is_followup=True,
        club_name=club_name,
    )

    db.refresh(inq)
    _ = inq.messages
    return {"ok": True, "inquiry": _serialize_inquiry(inq, include_messages=True)}


@router.get("/api/inquiry/attachments/{inquiry_id}/{filename}")
def get_inquiry_attachment(
    inquiry_id: int,
    filename: str,
    token: str = Query(...),
    db: Session = Depends(get_db),
):
    if not _verify_attachment_token(inquiry_id, filename, token):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="첨부파일 접근 권한이 없습니다.")

    inq = db.query(Inquiry).filter(Inquiry.id == inquiry_id).first()
    if not inq:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="문의를 찾을 수 없습니다.")

    path = safe_join(get_settings().storage_path / "inquiries" / inq.inquiry_no, filename)
    if not path.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="첨부파일을 찾을 수 없습니다.")
    return FileResponse(path)


# ---------------- Admin Inquiry Inbox Endpoints ----------------


@router.get("/api/admin/inquiries/unread-count")
def admin_inquiry_unread_count(
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    cnt = db.query(func.count(Inquiry.id)).filter(Inquiry.status == "pending").scalar() or 0
    return {"unread_count": int(cnt)}


@router.get("/api/admin/inquiries")
def admin_list_inquiries(
    status_filter: str = Query(default="all", alias="status"),
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    q = db.query(Inquiry).options(joinedload(Inquiry.messages))
    if status_filter in ("pending", "answered", "closed"):
        q = q.filter(Inquiry.status == status_filter)
    rows = q.order_by(Inquiry.updated_at.desc(), Inquiry.id.desc()).all()
    # Keep pending items at the top when viewing all
    if status_filter == "all":
        order_rank = {"pending": 0, "answered": 1, "closed": 2}
        rows.sort(key=lambda r: (order_rank.get(r.status, 9), -(r.updated_at.timestamp() if r.updated_at else 0)))
    pending_count = db.query(func.count(Inquiry.id)).filter(Inquiry.status == "pending").scalar() or 0
    answered_count = db.query(func.count(Inquiry.id)).filter(Inquiry.status == "answered").scalar() or 0
    total_count = db.query(func.count(Inquiry.id)).scalar() or 0
    return {
        "total_count": int(total_count),
        "pending_count": int(pending_count),
        "answered_count": int(answered_count),
        "items": [_serialize_inquiry(r, include_messages=True) for r in rows],
    }


@router.get("/api/admin/inquiries/{inquiry_id}")
def admin_get_inquiry(
    inquiry_id: int,
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    inq = db.query(Inquiry).options(joinedload(Inquiry.messages)).filter(Inquiry.id == inquiry_id).first()
    if not inq:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="문의를 찾을 수 없습니다.")

    # Find related tickets for quick admin context
    recs = (
        db.query(Recipient)
        .options(joinedload(Recipient.ticket))
        .filter(Recipient.student_id == inq.student_id, Recipient.pii_deleted_at.is_(None))
        .all()
    )
    related_tickets = [
        {
            "ticket_id": r.ticket.id,
            "management_no": r.ticket.management_no,
            "display_queue_no": r.ticket.display_queue_no,
            "capture_status": r.ticket.capture_status,
            "recipient_name": r.name,
            "phone_last4": r.phone[-4:] if r.phone else "",
        }
        for r in recs
        if r.ticket
    ]

    return {
        "inquiry": _serialize_inquiry(inq, include_messages=True),
        "related_tickets": related_tickets,
    }


class AdminReplyRequest(BaseModel):
    body: str = Field(..., min_length=1, max_length=2000)
    send_email: bool = True


@router.post("/api/admin/inquiries/{inquiry_id}/reply")
def admin_reply_inquiry(
    inquiry_id: int,
    payload: AdminReplyRequest,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    inq = db.query(Inquiry).options(joinedload(Inquiry.messages)).filter(Inquiry.id == inquiry_id).first()
    if not inq:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="문의를 찾을 수 없습니다.")

    clean_body = payload.body.strip()
    if not clean_body:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="답변 내용을 입력해 주세요.")

    now = datetime.now(timezone.utc)
    msg = InquiryMessage(
        inquiry_id=inq.id,
        sender_type="admin",
        sender_name=admin.display_name,
        body=clean_body,
        created_at=now,
    )
    db.add(msg)
    inq.status = "answered"
    inq.student_has_unread = True
    inq.last_admin_reply_at = now
    inq.updated_at = now
    log_audit(
        db,
        actor_type=admin.role,
        actor_id=str(admin.id),
        action="inquiry_replied",
        target_type="inquiry",
        target_id=inq.inquiry_no,
    )
    db.commit()

    email_sent = False
    email_message = "이메일 발송 안 함"
    if payload.send_email:
        club_name = str(get_setting(db, "club_name", "코드온") or "코드온")
        email_sent, email_message = send_inquiry_reply_email(
            to_email=inq.email,
            student_name=inq.name,
            inquiry_no=inq.inquiry_no,
            inquiry_title=inq.title,
            reply_body=clean_body,
            club_name=club_name,
        )

    db.refresh(inq)
    _ = inq.messages
    return {
        "ok": True,
        "email_sent": email_sent,
        "email_message": email_message,
        "inquiry": _serialize_inquiry(inq, include_messages=True),
    }


class AdminInquiryStatusRequest(BaseModel):
    status: str = Field(..., pattern="^(pending|answered|closed)$")


@router.patch("/api/admin/inquiries/{inquiry_id}/status")
def admin_update_inquiry_status(
    inquiry_id: int,
    payload: AdminInquiryStatusRequest,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    inq = db.query(Inquiry).filter(Inquiry.id == inquiry_id).first()
    if not inq:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="문의를 찾을 수 없습니다.")
    inq.status = payload.status
    inq.updated_at = datetime.now(timezone.utc)
    log_audit(
        db,
        actor_type=admin.role,
        actor_id=str(admin.id),
        action="inquiry_status_updated",
        target_type="inquiry",
        target_id=inq.inquiry_no,
        detail={"status": payload.status},
    )
    db.commit()
    return {"ok": True, "status": inq.status}
