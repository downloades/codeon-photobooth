from __future__ import annotations

import hashlib
import io
import json
from pathlib import Path
from threading import Semaphore
from typing import Dict, List, Tuple

from fastapi import HTTPException, status
import qrcode
from PIL import Image, ImageDraw, ImageFont, ImageOps

from app.core.config import get_settings
from app.core.security import safe_join
from app.models import Frame

_composite_sem: Semaphore | None = None


def _get_sem() -> Semaphore:
    global _composite_sem
    if _composite_sem is None:
        _composite_sem = Semaphore(get_settings().MAX_CONCURRENT_COMPOSITE)
    return _composite_sem


def validate_and_save_capture(raw_bytes: bytes, dest_path: Path) -> Tuple[int, int, str]:
    settings = get_settings()
    if len(raw_bytes) == 0 or len(raw_bytes) > settings.MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"이미지 크기가 허용 범위(최대 {settings.MAX_UPLOAD_BYTES // (1024 * 1024)}MB)를 벗어났습니다.",
        )

    try:
        img = Image.open(io.BytesIO(raw_bytes))
        img.verify()
        img = Image.open(io.BytesIO(raw_bytes))
        img = ImageOps.exif_transpose(img).convert("RGB")
    except Exception:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="유효한 이미지 파일이 아닙니다.")

    w, h = img.size
    if w < 100 or h < 100 or w > settings.MAX_IMAGE_DIMENSION or h > settings.MAX_IMAGE_DIMENSION:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="이미지 해상도가 허용 범위를 벗어났습니다.")

    dest_path.parent.mkdir(parents=True, exist_ok=True)
    out_buf = io.BytesIO()
    # Strip all EXIF/GPS metadata by saving clean RGB JPEG
    img.save(out_buf, format="JPEG", quality=92, optimize=True)
    data = out_buf.getvalue()
    dest_path.write_bytes(data)
    sha = hashlib.sha256(data).hexdigest()
    return w, h, sha


def _make_share_qr_badge(share_url: str, badge_size: int = 120) -> Image.Image:
    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=4,
        border=2,
    )
    qr.add_data(share_url)
    qr.make(fit=True)
    qr_img = qr.make_image(fill_color="black", back_color="white").convert("RGBA")
    inner_size = badge_size - 16
    qr_img = qr_img.resize((inner_size, inner_size), Image.Resampling.NEAREST)

    badge = Image.new("RGBA", (badge_size, badge_size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(badge)
    draw.rounded_rectangle(
        [0, 0, badge_size - 1, badge_size - 1],
        radius=12,
        fill=(255, 255, 255, 245),
        outline=(214, 211, 209, 255),
        width=2,
    )
    badge.alpha_composite(qr_img, dest=(8, 8))
    return badge


def composite_four_cut(
    frame: Frame,
    photo_paths: List[Path],
    dest_path: Path,
) -> Tuple[int, int, str, int]:
    if len(photo_paths) != 4:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="4컷 사진이 모두 필요합니다.")

    settings = get_settings()
    frames_dir = settings.storage_path / "frames"
    bg_path = safe_join(frames_dir, frame.bg_filename)
    ov_path = safe_join(frames_dir, frame.overlay_filename) if frame.overlay_filename else None
    slots: List[Dict[str, int]] = json.loads(frame.slots_json)
    if len(slots) != 4:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="프레임 슬롯 설정이 올바르지 않습니다.")

    sem = _get_sem()
    with sem:
        canvas_img = Image.new("RGBA", (1200, 1800), (255, 255, 255, 255))
        if bg_path.exists():
            with Image.open(bg_path) as bg_src:
                bg_rgba = bg_src.convert("RGBA")
                if bg_rgba.size != (1200, 1800):
                    bg_rgba = bg_rgba.resize((1200, 1800), Image.Resampling.LANCZOS)
                canvas_img.alpha_composite(bg_rgba)

        for idx, slot in enumerate(slots):
            p_path = photo_paths[idx]
            if not p_path.exists():
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"{idx + 1}번째 촬영 사진을 찾을 수 없습니다.")
            with Image.open(p_path) as src:
                rgb = ImageOps.exif_transpose(src).convert("RGBA")
                fitted = ImageOps.fit(
                    rgb,
                    (int(slot["w"]), int(slot["h"])),
                    method=Image.Resampling.LANCZOS,
                    centering=(0.5, 0.5),
                )
                canvas_img.alpha_composite(fitted, dest=(int(slot["x"]), int(slot["y"])))

        if ov_path and ov_path.exists():
            with Image.open(ov_path) as ov_src:
                ov_rgba = ov_src.convert("RGBA")
                if ov_rgba.size != (1200, 1800):
                    ov_rgba = ov_rgba.resize((1200, 1800), Image.Resampling.LANCZOS)
                canvas_img.alpha_composite(ov_rgba)

        # Stamp compact /share QR badge in bottom-right safe margin (76px inset for RP-108 trim safety)
        share_url = f"{settings.BASE_URL.rstrip('/')}/share"
        qr_badge = _make_share_qr_badge(share_url, badge_size=124)
        canvas_img.alpha_composite(qr_badge, dest=(1200 - 76 - 124, 1800 - 76 - 124))

        final_rgb = canvas_img.convert("RGB")
        buf = io.BytesIO()
        final_rgb.save(
            buf,
            format="JPEG",
            quality=95,
            dpi=(300, 300),
            subsampling=0,
        )
        data = buf.getvalue()
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        dest_path.write_bytes(data)
        sha = hashlib.sha256(data).hexdigest()
        return 1200, 1800, sha, len(data)


def generate_test_print_image(dest_path: Path) -> Path:
    img = Image.new("RGB", (1200, 1800), (255, 255, 255))
    draw = ImageDraw.Draw(img)

    # Outer edge crop check border & safe margin (RP-108 edge trim guide)
    draw.rectangle([0, 0, 1199, 1799], outline=(220, 38, 38), width=8)
    draw.rectangle([36, 36, 1164, 1764], outline=(37, 99, 235), width=4)

    # Color bars
    colors = [
        (239, 68, 68),
        (245, 158, 11),
        (16, 185, 129),
        (59, 130, 246),
        (139, 92, 246),
        (17, 24, 39),
    ]
    bw = 1040 // len(colors)
    for i, c in enumerate(colors):
        x0 = 80 + i * bw
        draw.rectangle([x0, 120, x0 + bw - 8, 280], fill=c)

    # 2x2 ratio guide boxes
    slots = [
        (80, 340, 580, 1006),
        (620, 340, 1120, 1006),
        (80, 1036, 580, 1702),
        (620, 1036, 1120, 1702),
    ]
    font = ImageFont.load_default()
    for idx, (x0, y0, x1, y1) in enumerate(slots, start=1):
        draw.rectangle([x0, y0, x1, y1], outline=(17, 24, 39), width=4)
        draw.line([x0, y0, x1, y1], fill=(209, 213, 219), width=2)
        draw.line([x1, y0, x0, y1], fill=(209, 213, 219), width=2)
        draw.text(((x0 + x1) // 2, (y0 + y1) // 2), f"SLOT {idx} (3:4)", fill=(17, 24, 39), font=font, anchor="mm")

    draw.text((600, 75), "CODEON PHOTOBOOTH - CP1500 TEST PRINT (1200x1800 / 300DPI)", fill=(17, 24, 39), font=font, anchor="mm")
    draw.text((600, 1735), "RED: EDGE | BLUE: SAFE MARGIN (36px)", fill=(37, 99, 235), font=font, anchor="mm")

    dest_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(dest_path, format="JPEG", quality=95, dpi=(300, 300), subsampling=0)
    return dest_path
