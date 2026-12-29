from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import List

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_ENV: str = "development"
    APP_NAME: str = "코드온 포토부스"
    BASE_URL: str = "https://photo.cdoeroom.cloud"

    SECRET_KEY: str = "dev-only-change-this-secret-key-in-production-min-32-chars"
    SESSION_COOKIE_SECURE: bool = False
    SESSION_COOKIE_SAMESITE: str = "lax"
    CORS_ORIGINS: str = "http://localhost:5173,http://127.0.0.1:5173,https://photo.cdoeroom.cloud"

    DATABASE_URL: str = "sqlite:///./data/photobooth.db"
    STORAGE_DIR: str = "./data/storage"
    BACKUP_DIR: str = "./data/backups"
    LOG_DIR: str = "./data/logs"

    MAX_UPLOAD_BYTES: int = 10 * 1024 * 1024  # 10 MB
    MAX_IMAGE_DIMENSION: int = 4096
    MAX_CONCURRENT_COMPOSITE: int = 2

    DISPLAY_DEVICE_TOKEN: str = "dev-display-token-change-in-prod"
    DEFAULT_REAUTH_TTL_SECONDS: int = 60
    DEFAULT_RETENTION_DAYS: int = 16

    SMTP_HOST: str = "smtp.gmail.com"
    SMTP_PORT: int = 587
    SMTP_USER: str = ""
    SMTP_PASSWORD: str = ""
    SMTP_FROM_NAME: str = "코드온 포토부스"

    @property
    def cors_origins_list(self) -> List[str]:
        return [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]

    @property
    def storage_path(self) -> Path:
        return Path(self.STORAGE_DIR).resolve()

    @property
    def backup_path(self) -> Path:
        return Path(self.BACKUP_DIR).resolve()

    @property
    def log_path(self) -> Path:
        return Path(self.LOG_DIR).resolve()

    def ensure_dirs(self) -> None:
        self.storage_path.mkdir(parents=True, exist_ok=True)
        for sub in ("captures", "finals", "frames", "temp", "exports", "inquiries"):
            (self.storage_path / sub).mkdir(parents=True, exist_ok=True)
        self.backup_path.mkdir(parents=True, exist_ok=True)
        self.log_path.mkdir(parents=True, exist_ok=True)
        if self.DATABASE_URL.startswith("sqlite:///"):
            db_file = self.DATABASE_URL.replace("sqlite:///", "", 1)
            if db_file != ":memory:":
                Path(db_file).resolve().parent.mkdir(parents=True, exist_ok=True)


@lru_cache
def get_settings() -> Settings:
    s = Settings()
    s.ensure_dirs()
    return s
