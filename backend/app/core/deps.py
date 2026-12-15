from __future__ import annotations

from datetime import datetime, timezone
from typing import Tuple

from fastapi import Cookie, Depends, Header, HTTPException, Query, Request, status
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import get_db
from app.core.security import constant_time_equals, hash_token
from app.models import Admin, AdminSession, CaptureSession, PrintAgent, SystemSetting


def _ensure_aware(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def get_current_admin(
    request: Request,
    db: Session = Depends(get_db),
    admin_session: str | None = Cookie(default=None),
) -> Tuple[Admin, AdminSession]:
    if not admin_session:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="관리자 로그인이 필요합니다.")
    token_hash = hash_token(admin_session)
    sess = db.query(AdminSession).filter(AdminSession.token_hash == token_hash).first()
    if not sess or _ensure_aware(sess.expires_at) <= datetime.now(timezone.utc):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="세션이 만료되었습니다. 다시 로그인해주세요.")
    admin = db.query(Admin).filter(Admin.id == sess.admin_id, Admin.is_active.is_(True)).first()
    if not admin:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="유효하지 않은 관리자 계정입니다.")

    if request.method in ("POST", "PUT", "PATCH", "DELETE"):
        csrf_header = request.headers.get("X-CSRF-Token", "")
        if not csrf_header or not constant_time_equals(csrf_header, sess.csrf_token):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="CSRF 검증에 실패했습니다.")

    return admin, sess


def require_super_admin(
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
) -> Tuple[Admin, AdminSession]:
    admin, sess = auth
    if admin.role != "super_admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="총괄 관리자 권한이 필요합니다.")
    return admin, sess


def require_reauth(
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
) -> Tuple[Admin, AdminSession]:
    admin, sess = auth
    if not sess.reauth_until or _ensure_aware(sess.reauth_until) <= datetime.now(timezone.utc):
        raise HTTPException(
            status_code=status.HTTP_428_PRECONDITION_REQUIRED,
            detail="개인정보 열람 또는 중요 작업을 위해 비밀번호 재인증이 필요합니다.",
        )
    # Single-use reauth: always require fresh password verification on next sensitive action
    sess.reauth_until = None
    db.commit()
    return admin, sess


def get_current_agent(
    authorization: str | None = Header(default=None),
    db: Session = Depends(get_db),
) -> PrintAgent:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Print Agent 인증 토큰이 필요합니다.")
    raw_token = authorization[7:].strip()
    if not raw_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Print Agent 인증 토큰이 비어 있습니다.")
    token_hash = hash_token(raw_token)
    agent = db.query(PrintAgent).filter(PrintAgent.token_hash == token_hash).first()
    if not agent or not agent.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="등록되지 않았거나 비활성화된 에이전트입니다.")
    if not agent.is_approved:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="관리자 승인이 필요한 에이전트입니다.")
    return agent


def verify_display_token(
    x_display_token: str | None = Header(default=None),
    token: str | None = Query(default=None),
    db: Session = Depends(get_db),
) -> str:
    provided = (x_display_token or token or "").strip()
    expected = get_settings().DISPLAY_DEVICE_TOKEN
    row = db.query(SystemSetting).filter(SystemSetting.key == "display_device_token").first()
    if row and row.value_json:
        import json
        try:
            val = json.loads(row.value_json)
            if isinstance(val, str) and val.strip():
                expected = val.strip()
        except Exception:
            pass
    if not provided or not constant_time_equals(provided, expected):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="전광판 운영 기기 인증이 필요합니다.")
    return provided


def get_capture_session(
    x_capture_session: str | None = Header(default=None),
    db: Session = Depends(get_db),
) -> CaptureSession:
    if not x_capture_session:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="촬영 세션 토큰이 필요합니다.")
    token_hash = hash_token(x_capture_session.strip())
    cs = db.query(CaptureSession).filter(CaptureSession.session_token_hash == token_hash).first()
    if not cs:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="유효하지 않은 촬영 세션입니다.")
    if _ensure_aware(cs.expires_at) <= datetime.now(timezone.utc):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="촬영 세션이 만료되었습니다.")
    if cs.status in ("completed", "expired", "aborted"):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="이미 종료된 촬영 세션입니다.")
    return cs
