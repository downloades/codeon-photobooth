from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

from app.api import admin_ops, auth, frames, inquiry, kiosk, print_agent, share, tickets
from app.core.config import get_settings
from app.core.database import Base, SessionLocal, engine
from app.core.reset_lock import is_db_resetting
from app.services.audit_service import log_error
from app.services.bootstrap_service import ensure_bootstrap_data


_RESET_BYPASS_PATHS = {
    "/api/health",
    "/api/system/reset-status",
    "/api/admin/system/reset",
}

_WEB_ERROR_PREFIXES = ("/api/share", "/api/inquiry", "/api/admin")


def _record_web_error(*, code: str, message: str, severity: str = "error") -> None:
    try:
        with SessionLocal() as db:
            log_error(db, source="web", code=code, message=message, severity=severity)
            db.commit()
    except Exception:
        pass


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        if is_db_resetting() and request.url.path.startswith("/api/") and request.url.path not in _RESET_BYPASS_PATHS:
            return JSONResponse(
                status_code=503,
                content={
                    "detail": "현재 시스템 데이터베이스 초기화가 진행 중입니다. 잠시만 기다려주세요.",
                    "resetting": True,
                },
                headers={"Cache-Control": "no-store"},
            )
        path = request.url.path
        try:
            response = await call_next(request)
        except Exception as exc:
            if path.startswith("/api/"):
                _record_web_error(
                    code="HTTP_500",
                    message=f"{request.method} {path} 서버 오류: {exc}",
                    severity="error",
                )
            raise

        if path.startswith("/api/"):
            if response.status_code >= 500:
                _record_web_error(
                    code=f"HTTP_{response.status_code}",
                    message=f"{request.method} {path} 응답 오류 (HTTP {response.status_code})",
                    severity="error",
                )
            elif (
                400 <= response.status_code < 500
                and path.startswith(_WEB_ERROR_PREFIXES)
                and not (path == "/api/admin/me" and response.status_code == 401)
            ):
                _record_web_error(
                    code=f"HTTP_{response.status_code}",
                    message=f"{request.method} {path} 요청 오류 (HTTP {response.status_code})",
                    severity="warning",
                )

        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        if path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        return response


@asynccontextmanager
async def lifespan(_app: FastAPI):
    settings = get_settings()
    settings.ensure_dirs()
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        ensure_bootstrap_data(db)
    yield


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="CODEON PHOTOBOOTH API",
        version="1.0.0",
        lifespan=lifespan,
        docs_url="/api/docs" if settings.APP_ENV == "development" else None,
        redoc_url=None,
    )

    app.add_middleware(SecurityHeadersMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins_list,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-CSRF-Token", "X-Capture-Session", "X-Display-Token", "X-Client-UUID", "X-Kiosk-Step"],
    )

    app.include_router(auth.router)
    app.include_router(kiosk.router)
    app.include_router(tickets.router)
    app.include_router(frames.router)
    app.include_router(print_agent.router)
    app.include_router(admin_ops.router)
    app.include_router(share.router)
    app.include_router(inquiry.router)

    @app.get("/api/health")
    def health():
        return {"status": "ok", "service": "codeon-photobooth", "resetting": is_db_resetting()}

    @app.get("/api/system/reset-status")
    def system_reset_status():
        return {"resetting": is_db_resetting()}

    return app


app = create_app()
