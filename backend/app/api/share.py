from __future__ import annotations

import hashlib
import hmac
import re
import time
from collections import defaultdict
from datetime import datetime, timezone
from threading import Lock
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session, joinedload

from app.core.config import get_settings
from app.core.database import get_db
from app.core.security import iso_utc, safe_join
from app.models import CaptureSession, FinalPhoto, Recipient, Ticket
from app.services.audit_service import log_audit
from app.services.settings_service import get_all_settings, sanitize_share_contact_channels

router = APIRouter(prefix="/api/share", tags=["share"])

_RATE_LOCK = Lock()
_FAILED_ATTEMPTS: Dict[str, List[float]] = defaultdict(list)
_BLOCKED_UNTIL: Dict[str, float] = {}
_MAX_FAILS = 5
_WINDOW_SEC = 60.0
_COOLDOWN_SEC = 60.0


def _rate_key(meta: Dict[str, Any]) -> str:
    uuid_val = meta.get("client_uuid")
    ip_val = meta.get("ip") or "unknown"
    return f"uuid:{uuid_val}" if uuid_val else f"ip:{ip_val}"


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


class ShareLookupRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=60)
    student_id: str = Field(..., min_length=1, max_length=32)
    phone: str = Field(..., min_length=4, max_length=32)
    client_uuid: Optional[str] = Field(default=None, max_length=64)


def _extract_client_meta(request: Request, client_uuid: Optional[str] = None) -> Dict[str, Any]:
    cf_ip = (request.headers.get("cf-connecting-ip") or "").strip()
    xff = (request.headers.get("x-forwarded-for") or "").strip()
    x_real = (request.headers.get("x-real-ip") or "").strip()
    socket_ip = request.client.host if request.client else ""
    xff_first = xff.split(",")[0].strip() if xff else ""
    public_ip = cf_ip or xff_first or x_real or socket_ip
    proxy_ip = x_real or socket_ip
    uuid_val = (client_uuid or request.headers.get("x-client-uuid") or "").strip() or None
    return {
        "ip": public_ip or None,
        "internal_ip": proxy_ip or None,
        "forwarded_for": xff or None,
        "client_uuid": uuid_val,
    }


def _normalize_phone(raw: str) -> str:
    return re.sub(r"\D", "", raw or "")


def _sign_share_token(ticket_id: int, exp: int) -> str:
    secret = get_settings().SECRET_KEY.encode("utf-8")
    msg = f"share:{ticket_id}:{exp}".encode("utf-8")
    sig = hmac.new(secret, msg, hashlib.sha256).hexdigest()
    return f"{exp}.{sig}"


def _verify_share_token(ticket_id: int, token: str) -> bool:
    try:
        exp_str, sig = token.split(".", 1)
        exp = int(exp_str)
    except Exception:
        return False
    if exp < int(time.time()):
        return False
    expected = _sign_share_token(ticket_id, exp).split(".", 1)[1]
    return hmac.compare_digest(sig, expected)


@router.get("/info")
def share_info(db: Session = Depends(get_db)):
    cfg = get_all_settings(db)
    channels = [
        ch
        for ch in sanitize_share_contact_channels(cfg.get("share_contact_channels"))
        if ch["enabled"] and (ch["label"] or ch["value"] or ch["url"])
    ]
    return {
        "share_enabled": bool(cfg.get("share_enabled", True)),
        "event_name": cfg["event_name"],
        "school_name": cfg["school_name"],
        "club_name": cfg["club_name"],
        "site_tab_title": cfg.get("site_tab_title", "코드온 포토부스 | CODEON PHOTOBOOTH"),
        "brand_en_name": cfg.get("brand_en_name", "CODEON PHOTOBOOTH"),
        "brand_ko_title": cfg.get("brand_ko_title", ""),
        "event_date": cfg["event_date"],
        "retention_days": int(cfg["retention_days"]),
        "contact_notice": str(cfg.get("share_contact_notice") or "").strip(),
        "contact_channels": channels,
    }


@router.post("/lookup")
def share_lookup(payload: ShareLookupRequest, request: Request, db: Session = Depends(get_db)):
    if not bool(get_setting(db, "share_enabled", True)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="현재 사진 다운로드(/share) 서비스가 일시 중단되었습니다. 1:1 문의를 이용해 주세요.")
    meta = _extract_client_meta(request, payload.client_uuid)
    rkey = _rate_key(meta)
    _check_rate_limit(rkey)

    name = payload.name.strip()
    student_id = payload.student_id.strip()
    phone_digits = _normalize_phone(payload.phone)
    if not name or not student_id or len(phone_digits) < 4:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="이름, 학번, 전화번호를 정확히 입력해주세요.")

    now = datetime.now(timezone.utc)
    rows = (
        db.query(Recipient, Ticket, FinalPhoto)
        .join(Ticket, Recipient.ticket_id == Ticket.id)
        .join(FinalPhoto, FinalPhoto.ticket_id == Ticket.id)
        .options(joinedload(Ticket.capture_session).joinedload(CaptureSession.frame))
        .filter(
            Recipient.pii_deleted_at.is_(None),
            Recipient.name == name,
            Recipient.student_id == student_id,
            Ticket.status != "void",
        )
        .order_by(FinalPhoto.created_at.desc())
        .all()
    )

    exp = int(time.time()) + 1800
    items: List[Dict[str, Any]] = []
    expired_count = 0
    for rec, ticket, fp in rows:
        if _normalize_phone(rec.phone) != phone_digits:
            continue
        if rec.retention_until:
            ret_dt = rec.retention_until.replace(tzinfo=timezone.utc) if rec.retention_until.tzinfo is None else rec.retention_until
            if ret_dt < now:
                expired_count += 1
                continue
        tok = _sign_share_token(ticket.id, exp)
        frame_name = ticket.capture_session.frame.name if (ticket.capture_session and ticket.capture_session.frame) else "기본 프레임"
        items.append(
            {
                "ticket_id": ticket.id,
                "management_no": ticket.management_no,
                "frame_name": frame_name,
                "created_at": iso_utc(fp.created_at),
                "retention_until": iso_utc(rec.retention_until),
                "image_url": f"/api/share/photos/{ticket.id}?token={tok}",
                "download_url": f"/api/share/photos/{ticket.id}?token={tok}&download=1",
            }
        )

    _record_lookup_result(rkey, success=(len(items) > 0 or expired_count > 0))
    log_audit(
        db,
        actor_type="public",
        actor_id=student_id,
        action="share_lookup",
        detail={
            "matched_count": len(items),
            "expired_count": expired_count,
            "input_name": name,
            "input_phone": payload.phone.strip(),
            **meta,
        },
        ip_address=meta["ip"],
    )
    db.commit()
    return {"items": items, "expired_count": expired_count}


@router.get("/photos/{ticket_id}")
def share_get_photo(
    ticket_id: int,
    request: Request,
    token: str = Query(...),
    download: int = Query(default=0),
    client_uuid: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
):
    if not bool(get_setting(db, "share_enabled", True)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="현재 사진 다운로드(/share) 서비스가 일시 중단되었습니다.")
    if not _verify_share_token(ticket_id, token):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="다운로드 권한이 없거나 만료되었습니다. 다시 조회해주세요.")

    rec = db.query(Recipient).filter(Recipient.ticket_id == ticket_id, Recipient.pii_deleted_at.is_(None)).first()
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="보관 기간이 만료되었거나 삭제된 사진입니다.")
    if rec.retention_until:
        ret_dt = rec.retention_until.replace(tzinfo=timezone.utc) if rec.retention_until.tzinfo is None else rec.retention_until
        if ret_dt < datetime.now(timezone.utc):
            raise HTTPException(status_code=status.HTTP_410_GONE, detail="보관 기한이 지나 다운로드할 수 없습니다.")

    ticket = db.query(Ticket).filter(Ticket.id == ticket_id, Ticket.status != "void").first()
    fp = db.query(FinalPhoto).filter(FinalPhoto.ticket_id == ticket_id).first()
    if not ticket or not fp:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="완성된 사진을 찾을 수 없습니다.")

    path = safe_join(get_settings().storage_path, fp.file_path)
    if not path.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="사진 파일을 찾을 수 없습니다.")

    headers = {"Cache-Control": "no-store"}
    if download:
        meta = _extract_client_meta(request, client_uuid)
        headers["Content-Disposition"] = f'attachment; filename="CODEON_{ticket.management_no}_4cut.jpg"'
        log_audit(
            db,
            actor_type="public",
            actor_id=str(ticket.id),
            action="share_download",
            target_type="ticket",
            target_id=ticket.management_no,
            detail={"management_no": ticket.management_no, **meta},
            ip_address=meta["ip"],
        )
        db.commit()
    return FileResponse(path, media_type="image/jpeg", headers=headers)
