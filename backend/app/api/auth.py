from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import get_db
from app.core.deps import get_current_admin, require_super_admin
from app.core.security import (
    generate_secure_token,
    hash_password,
    hash_token,
    rate_limiter,
    verify_password,
)
from app.models import Admin, AdminSession
from app.services.audit_service import log_audit
from app.services.settings_service import get_setting

router = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    password: str = Field(..., min_length=1, max_length=128)


class ReauthRequest(BaseModel):
    password: str = Field(..., min_length=1, max_length=128)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=8, max_length=128)


class CreateAdminRequest(BaseModel):
    username: str = Field(..., min_length=2, max_length=64)
    display_name: str = Field(..., min_length=1, max_length=64)
    role: str = Field(default="operator", pattern="^(super_admin|operator)$")
    password: str = Field(..., min_length=8, max_length=128)


class UpdateAdminRequest(BaseModel):
    display_name: Optional[str] = Field(default=None, min_length=1, max_length=64)
    role: Optional[str] = Field(default=None, pattern="^(super_admin|operator)$")
    is_active: Optional[bool] = None
    password: Optional[str] = Field(default=None, min_length=8, max_length=128)


def _client_ip(request: Request) -> str:
    xff = request.headers.get("X-Forwarded-For")
    if xff:
        return xff.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


@router.post("/login")
def login(payload: LoginRequest, request: Request, response: Response, db: Session = Depends(get_db)):
    ip = _client_ip(request)
    allowed, retry = rate_limiter.check(f"admin_login:{ip}", limit=10, window_seconds=60)
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"로그인 시도가 너무 많습니다. {retry}초 후 다시 시도하세요.",
        )

    admin = db.query(Admin).filter(Admin.username == payload.username.strip()).first()
    if not admin or not admin.is_active or not verify_password(admin.password_hash, payload.password):
        log_audit(db, actor_type="system", actor_id=None, action="admin_login_failed", detail={"username": payload.username}, ip_address=ip)
        db.commit()
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="아이디 또는 비밀번호가 올바르지 않습니다.")

    raw_token = generate_secure_token(32)
    csrf_token = generate_secure_token(24)
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(hours=12)

    sess = AdminSession(
        admin_id=admin.id,
        token_hash=hash_token(raw_token),
        csrf_token=csrf_token,
        expires_at=expires_at,
        ip_address=ip,
        user_agent=(request.headers.get("User-Agent") or "")[:255],
    )
    admin.last_login_at = now
    db.add(sess)
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="admin_login", ip_address=ip)
    db.commit()

    settings = get_settings()
    response.set_cookie(
        key="admin_session",
        value=raw_token,
        httponly=True,
        secure=settings.SESSION_COOKIE_SECURE,
        samesite=settings.SESSION_COOKIE_SAMESITE,
        path="/",
    )
    return {
        "id": admin.id,
        "username": admin.username,
        "display_name": admin.display_name,
        "role": admin.role,
        "csrf_token": csrf_token,
        "reauth_until": None,
    }


@router.post("/logout")
def logout(
    request: Request,
    response: Response,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, sess = auth
    db.delete(sess)
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="admin_logout", ip_address=_client_ip(request))
    db.commit()
    response.delete_cookie("admin_session", path="/")
    return {"ok": True}


@router.get("/me")
def me(auth: Tuple[Admin, AdminSession] = Depends(get_current_admin)):
    admin, sess = auth
    now = datetime.now(timezone.utc)
    reauth_active = bool(
        sess.reauth_until
        and (sess.reauth_until.replace(tzinfo=timezone.utc) if sess.reauth_until.tzinfo is None else sess.reauth_until) > now
    )
    return {
        "id": admin.id,
        "username": admin.username,
        "display_name": admin.display_name,
        "role": admin.role,
        "csrf_token": sess.csrf_token,
        "reauth_active": reauth_active,
        "reauth_until": sess.reauth_until.isoformat() if reauth_active and sess.reauth_until else None,
    }


@router.post("/reauth")
def reauth(
    payload: ReauthRequest,
    request: Request,
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    admin, sess = auth
    if not verify_password(admin.password_hash, payload.password):
        log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="reauth_failed", ip_address=_client_ip(request))
        db.commit()
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="비밀번호가 일치하지 않습니다.")

    ttl = int(get_setting(db, "reauth_ttl_seconds", 60))
    until = datetime.now(timezone.utc) + timedelta(seconds=max(15, min(300, ttl)))
    sess.reauth_until = until
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="reauth_success", detail={"ttl": ttl}, ip_address=_client_ip(request))
    db.commit()
    return {"reauth_active": True, "reauth_until": until.isoformat(), "ttl_seconds": ttl}


@router.post("/change-password")
def change_own_password(
    payload: ChangePasswordRequest,
    request: Request,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    if not verify_password(admin.password_hash, payload.current_password):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="현재 비밀번호가 일치하지 않습니다.")
    admin.password_hash = hash_password(payload.new_password)
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="password_changed", ip_address=_client_ip(request))
    db.commit()
    return {"ok": True}


@router.get("/admins")
def list_admins(
    _auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    rows: List[Admin] = db.query(Admin).order_by(Admin.id.asc()).all()
    return [
        {
            "id": a.id,
            "username": a.username,
            "display_name": a.display_name,
            "role": a.role,
            "is_active": a.is_active,
            "last_login_at": a.last_login_at.isoformat() if a.last_login_at else None,
            "created_at": a.created_at.isoformat(),
        }
        for a in rows
    ]


@router.post("/admins")
def create_admin(
    payload: CreateAdminRequest,
    request: Request,
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    actor, _ = auth
    if db.query(Admin).filter(Admin.username == payload.username.strip()).first():
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="이미 존재하는 아이디입니다.")
    new_admin = Admin(
        username=payload.username.strip(),
        display_name=payload.display_name.strip(),
        role=payload.role,
        password_hash=hash_password(payload.password),
        is_active=True,
    )
    db.add(new_admin)
    db.flush()
    log_audit(
        db,
        actor_type=actor.role,
        actor_id=str(actor.id),
        action="admin_created",
        target_type="admin",
        target_id=str(new_admin.id),
        detail={"username": new_admin.username, "role": new_admin.role},
        ip_address=_client_ip(request),
    )
    db.commit()
    return {"id": new_admin.id, "username": new_admin.username, "display_name": new_admin.display_name, "role": new_admin.role}


@router.patch("/admins/{admin_id}")
def update_admin(
    admin_id: int,
    payload: UpdateAdminRequest,
    request: Request,
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    actor, _ = auth
    target = db.query(Admin).filter(Admin.id == admin_id).first()
    if not target:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="관리자를 찾을 수 없습니다.")
    if payload.display_name is not None:
        target.display_name = payload.display_name.strip()
    if payload.role is not None:
        target.role = payload.role
    if payload.is_active is not None:
        if target.id == actor.id and not payload.is_active:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="본인 계정은 비활성화할 수 없습니다.")
        target.is_active = payload.is_active
    if payload.password is not None:
        target.password_hash = hash_password(payload.password)
    log_audit(
        db,
        actor_type=actor.role,
        actor_id=str(actor.id),
        action="admin_updated",
        target_type="admin",
        target_id=str(target.id),
        ip_address=_client_ip(request),
    )
    db.commit()
    return {"ok": True}
