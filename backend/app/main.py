from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.base import BaseHTTPMiddleware

from app.api import admin_ops, auth, frames, kiosk, print_agent, tickets
from app.core.config import get_settings
from app.core.database import Base, SessionLocal, engine
from app.services.bootstrap_service import ensure_bootstrap_data


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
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
        allow_headers=["Authorization", "Content-Type", "X-CSRF-Token", "X-Capture-Session", "X-Display-Token"],
    )

    app.include_router(auth.router)
    app.include_router(kiosk.router)
    app.include_router(tickets.router)
    app.include_router(frames.router)
    app.include_router(print_agent.router)
    app.include_router(admin_ops.router)

    @app.get("/api/health")
    def health():
        return {"status": "ok", "service": "codeon-photobooth"}

    return app


app = create_app()
