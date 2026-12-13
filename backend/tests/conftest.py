from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path

from PIL import Image

_TMP_DIR = tempfile.TemporaryDirectory()
os.environ["APP_ENV"] = "development"
os.environ["DATABASE_URL"] = f"sqlite:///{Path(_TMP_DIR.name) / 'pytest_suite.db'}"
os.environ["STORAGE_DIR"] = str(Path(_TMP_DIR.name) / "storage")
os.environ["BACKUP_DIR"] = str(Path(_TMP_DIR.name) / "backups")
os.environ["LOG_DIR"] = str(Path(_TMP_DIR.name) / "logs")
os.environ["DISPLAY_DEVICE_TOKEN"] = "test-display-token"


def ensure_test_frame(db) -> None:
    from app.core.config import get_settings
    from app.models import Frame
    from app.services.bootstrap_service import DEFAULT_SLOTS
    from app.services.settings_service import set_settings

    set_settings(db, {"auto_pause_on_printer_error": False})

    if db.query(Frame).count() > 0:
        return
    frames_dir = get_settings().storage_path / "frames"
    frames_dir.mkdir(parents=True, exist_ok=True)
    bg_name = "test_theme_bg.png"
    Image.new("RGBA", (1200, 1800), (255, 255, 255, 255)).save(frames_dir / bg_name, "PNG")
    db.add(
        Frame(
            name="테스트테마",
            slug="test-theme",
            description="테스트용 프레임",
            bg_filename=bg_name,
            slots_json=json.dumps(DEFAULT_SLOTS),
            is_active=True,
            sort_order=1,
        )
    )
    db.commit()
