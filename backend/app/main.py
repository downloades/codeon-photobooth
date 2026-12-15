from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

from app.api import admin_ops, auth, frames, kiosk, print_agent, share, tickets
from app.core.config import get_settings
from app.core.database import Base, SessionLocal, engine
from app.core.reset_lock import is_db_resetting
from app.services.bootstrap_service import ensure_bootstrap_data


_RESET_BYPASS_PATHS = {
    "/api/health",
    "/api/system/reset-status",
    "/api/admin/system/reset",
}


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
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        if request.url.path.startswith("/api/"):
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
        allow_headers=["Authorization", "Content-Type", "X-CSRF-Token", "X-Capture-Session", "X-Display-Token", "X-Client-UUID"],
    )

    app.include_router(auth.router)
    app.include_router(kiosk.router)
    app.include_router(tickets.router)
    app.include_router(frames.router)
    app.include_router(print_agent.router)
    app.include_router(admin_ops.router)
    app.include_router(share.router)

    @app.get("/api/health")
    def health():
        return {"status": "ok", "service": "codeon-photobooth", "resetting": is_db_resetting()}

    @app.get("/api/system/reset-status")
    def system_reset_status():
        return {"resetting": is_db_resetting()}

    return app


app = create_app()
