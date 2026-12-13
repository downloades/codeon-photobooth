from __future__ import annotations

import json
from pathlib import Path
from typing import Dict, List

from PIL import Image, ImageDraw, ImageFont
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.models import Frame, PrintInventory, TicketPrintConfig

# 1200 x 1800 (2:3 portrait), 2x2 grid of 3:4 portrait slots with safe margins for RP-108
DEFAULT_SLOTS: List[Dict[str, int]] = [
    {"x": 66, "y": 140, "w": 510, "h": 680},
    {"x": 624, "y": 140, "w": 510, "h": 680},
    {"x": 66, "y": 850, "w": 510, "h": 680},
    {"x": 624, "y": 850, "w": 510, "h": 680},
]


def _load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [
        Path(__file__).resolve().parents[2] / "assets" / "fonts" / "NanumGothicBold.ttf",
        Path("/usr/share/fonts/truetype/nanum/NanumGothicBold.ttf"),
        Path("C:/Windows/Fonts/malgunbd.ttf"),
        Path("C:/Windows/Fonts/malgun.ttf"),
    ]
    for p in candidates:
        if p.exists():
            try:
                return ImageFont.truetype(str(p), size=size)
            except Exception:
                pass
    return ImageFont.load_default()


def _create_default_frame_images(frames_dir: Path, slug: str, bg_color: tuple, accent: tuple, title: str, subtitle: str) -> tuple[str, str, str]:
    bg_name = f"{slug}_bg.png"
    ov_name = f"{slug}_overlay.png"
    th_name = f"{slug}_thumb.png"

    bg_path = frames_dir / bg_name
    ov_path = frames_dir / ov_name
    th_path = frames_dir / th_name

    # Background 1200x1800
    bg = Image.new("RGBA", (1200, 1800), bg_color)
    draw_bg = ImageDraw.Draw(bg)
    # Subtle outer safe-margin border
    draw_bg.rectangle([36, 36, 1164, 1764], outline=accent, width=4)
    bg.save(bg_path, "PNG")

    # Overlay 1200x1800 (transparent center, header & footer branding)
    ov = Image.new("RGBA", (1200, 1800), (0, 0, 0, 0))
    draw_ov = ImageDraw.Draw(ov)
    font_title = _load_font(44)
    font_sub = _load_font(28)

    # Top header
    draw_ov.text((600, 82), title, fill=accent, font=font_title, anchor="mm")
    # Slot thin borders
    for s in DEFAULT_SLOTS:
        draw_ov.rectangle([s["x"] - 2, s["y"] - 2, s["x"] + s["w"] + 2, s["y"] + s["h"] + 2], outline=accent, width=3)

    # Bottom footer (safe margin above bottom edge)
    draw_ov.text((600, 1625), "CODEON PHOTOBOOTH", fill=accent, font=font_title, anchor="mm")
    draw_ov.text((600, 1685), subtitle, fill=accent, font=font_sub, anchor="mm")
    ov.save(ov_path, "PNG")

    # Thumbnail 400x600
    thumb = Image.alpha_composite(bg, ov)
    draw_th = ImageDraw.Draw(thumb)
    for idx, s in enumerate(DEFAULT_SLOTS, start=1):
        draw_th.rectangle([s["x"], s["y"], s["x"] + s["w"], s["y"] + s["h"]], fill=(229, 231, 235, 255))
        draw_th.text((s["x"] + s["w"] // 2, s["y"] + s["h"] // 2), f"CUT {idx}", fill=(107, 114, 128, 255), font=font_title, anchor="mm")
    thumb = thumb.convert("RGB").resize((400, 600), Image.Resampling.LANCZOS)
    thumb.save(th_path, "PNG")

    return bg_name, ov_name, th_name


def ensure_bootstrap_data(db: Session) -> None:
    # 1. PrintInventory singleton
    inv = db.query(PrintInventory).filter(PrintInventory.id == 1).first()
    if not inv:
        db.add(PrintInventory(id=1))

    # 2. TicketPrintConfig for 4, 6, 10
    existing_layouts = {c.layout_type for c in db.query(TicketPrintConfig).all()}
    for layout in ("4", "6", "10"):
        if layout not in existing_layouts:
            db.add(TicketPrintConfig(layout_type=layout))

    # Frames are uploaded by the organizer in Admin -> Frame Management
    db.commit()
