from __future__ import annotations

import io
import json
import re
import uuid
from collections import Counter, deque
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile, status
from PIL import Image, ImageDraw
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import get_db
from app.core.deps import get_current_admin, require_reauth, require_super_admin
from app.core.security import iso_utc, safe_join
from app.models import Admin, AdminSession, Frame
from app.services.audit_service import log_audit
from app.services.bootstrap_service import DEFAULT_SLOTS

router = APIRouter(prefix="/api/admin/frames", tags=["admin-frames"])


class FrameUpdateRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=80)
    description: Optional[str] = Field(default=None, max_length=255)
    is_active: Optional[bool] = None
    sort_order: Optional[int] = None
    slots: Optional[List[Dict[str, int]]] = None


@router.get("")
def list_frames(
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    frames = db.query(Frame).order_by(Frame.sort_order.asc(), Frame.id.asc()).all()
    return [
        {
            "id": f.id,
            "name": f.name,
            "slug": f.slug,
            "description": f.description,
            "is_active": f.is_active,
            "sort_order": f.sort_order,
            "slots": json.loads(f.slots_json),
            "bg_url": f"/api/kiosk/frames/{f.id}/asset/bg",
            "overlay_url": f"/api/kiosk/frames/{f.id}/asset/overlay" if f.overlay_filename else None,
            "thumb_url": f"/api/kiosk/frames/{f.id}/asset/thumb" if f.thumbnail_filename else None,
            "updated_at": iso_utc(f.updated_at),
        }
        for f in frames
    ]


def _generate_unique_slug(db: Session, name: str, raw_slug: Optional[str]) -> str:
    base_src = (raw_slug or "").strip() or name.strip()
    base = re.sub(r"[^a-z0-9\-]", "-", base_src.lower())
    base = re.sub(r"-+", "-", base).strip("-")
    if not base:
        base = f"frame-{uuid.uuid4().hex[:8]}"
    candidate = base[:56]
    idx = 2
    while db.query(Frame).filter(Frame.slug == candidate).first() is not None:
        suffix = f"-{idx}"
        candidate = f"{base[:64 - len(suffix)]}{suffix}"
        idx += 1
    return candidate


def _build_auto_thumbnail(bg_bytes: bytes, ov_bytes: Optional[bytes]) -> bytes:
    with Image.open(io.BytesIO(bg_bytes)) as bg_src:
        canvas = bg_src.convert("RGBA")
        if canvas.size != (1200, 1800):
            canvas = canvas.resize((1200, 1800), Image.Resampling.LANCZOS)
    if ov_bytes:
        with Image.open(io.BytesIO(ov_bytes)) as ov_src:
            ov_rgba = ov_src.convert("RGBA")
            if ov_rgba.size != (1200, 1800):
                ov_rgba = ov_rgba.resize((1200, 1800), Image.Resampling.LANCZOS)
            canvas.alpha_composite(ov_rgba)
    thumb = canvas.resize((400, 600), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    thumb.save(out, format="PNG")
    return out.getvalue()


def _find_boxes_from_mask(mask: List[bool], mw: int, mh: int) -> Optional[List[Dict[str, int]]]:
    visited = bytearray(mw * mh)
    comps: List[Tuple[int, int, int, int, int]] = []
    for start_idx in range(mw * mh):
        if not mask[start_idx] or visited[start_idx]:
            continue
        q = deque([start_idx])
        visited[start_idx] = 1
        area = 0
        min_x = mw
        max_x = 0
        min_y = mh
        max_y = 0
        while q:
            idx = q.popleft()
            y, x = divmod(idx, mw)
            area += 1
            if x < min_x:
                min_x = x
            if x > max_x:
                max_x = x
            if y < min_y:
                min_y = y
            if y > max_y:
                max_y = y
            if x > 0 and mask[idx - 1] and not visited[idx - 1]:
                visited[idx - 1] = 1
                q.append(idx - 1)
            if x + 1 < mw and mask[idx + 1] and not visited[idx + 1]:
                visited[idx + 1] = 1
                q.append(idx + 1)
            if y > 0 and mask[idx - mw] and not visited[idx - mw]:
                visited[idx - mw] = 1
                q.append(idx - mw)
            if y + 1 < mh and mask[idx + mw] and not visited[idx + mw]:
                visited[idx + mw] = 1
                q.append(idx + mw)
        # Trim sparse 1-2px leaked tails from bounding box using >=65% row/col coverage
        while min_y < max_y:
            row_cnt = sum(1 for xx in range(min_x, max_x + 1) if mask[min_y * mw + xx])
            if row_cnt >= (max_x - min_x + 1) * 0.65:
                break
            min_y += 1
        while max_y > min_y:
            row_cnt = sum(1 for xx in range(min_x, max_x + 1) if mask[max_y * mw + xx])
            if row_cnt >= (max_x - min_x + 1) * 0.65:
                break
            max_y -= 1
        while min_x < max_x:
            col_cnt = sum(1 for yy in range(min_y, max_y + 1) if mask[yy * mw + min_x])
            if col_cnt >= (max_y - min_y + 1) * 0.65:
                break
            min_x += 1
        while max_x > min_x:
            col_cnt = sum(1 for yy in range(min_y, max_y + 1) if mask[yy * mw + max_x])
            if col_cnt >= (max_y - min_y + 1) * 0.65:
                break
            max_x -= 1
        bw = (max_x - min_x + 1) * 4
        bh = (max_y - min_y + 1) * 4
        if area >= 1500 and 200 <= bw <= 1050 and 200 <= bh <= 1250:
            comps.append((area, min_x * 4, min_y * 4, bw, bh))
    if len(comps) < 4:
        return None
    top4 = sorted(comps, key=lambda c: c[0], reverse=True)[:4]
    by_y = sorted(top4, key=lambda c: c[2])
    row1 = sorted(by_y[:2], key=lambda c: c[1])
    row2 = sorted(by_y[2:], key=lambda c: c[1])
    ordered = row1 + row2
    return [
        {
            "x": max(0, min(1199, x)),
            "y": max(0, min(1799, y)),
            "w": max(50, min(1200 - max(0, x), w)),
            "h": max(50, min(1800 - max(0, y), h)),
        }
        for _, x, y, w, h in ordered
    ]


def _detect_four_slots(bg_bytes: bytes, ov_bytes: Optional[bytes] = None) -> Optional[List[Dict[str, int]]]:
    for raw in [ov_bytes, bg_bytes]:
        if not raw:
            continue
        try:
            with Image.open(io.BytesIO(raw)) as src:
                rgba = src.convert("RGBA").resize((300, 450), Image.Resampling.NEAREST)
                pixels = list(rgba.getdata())
        except Exception:
            continue
        # 1) Transparent cutout slots
        trans_mask = [p[3] < 128 for p in pixels]
        res = _find_boxes_from_mask(trans_mask, 300, 450)
        if res:
            return res

        # 1.5) Exact Canva placeholder color (#c8d1d9 -> RGB 200, 209, 217)
        canva_mask = [
            p[3] >= 128
            and abs(p[0] - 200) <= 4
            and abs(p[1] - 209) <= 4
            and abs(p[2] - 217) <= 4
            for p in pixels
        ]
        res = _find_boxes_from_mask(canva_mask, 300, 450)
        if res:
            return res

        # 2) Dominant flat-color placeholder slots (works on patterned/wood/textured backgrounds)
        flat_buckets: List[Tuple[int, int, int]] = []
        mw, mh = 300, 450
        for y in range(15, mh - 40):
            for x in range(10, mw - 10):
                c = pixels[y * mw + x]
                if c[3] < 128:
                    continue
                if c[0] >= 245 and c[1] >= 245 and c[2] >= 245:
                    continue
                if c[0] <= 12 and c[1] <= 12 and c[2] <= 12:
                    continue
                cr = pixels[y * mw + x + 1]
                cd = pixels[(y + 1) * mw + x]
                if (
                    max(abs(c[0] - cr[0]), abs(c[1] - cr[1]), abs(c[2] - cr[2])) <= 5
                    and max(abs(c[0] - cd[0]), abs(c[1] - cd[1]), abs(c[2] - cd[2])) <= 5
                ):
                    flat_buckets.append((c[0] // 8 * 8, c[1] // 8 * 8, c[2] // 8 * 8))

        for (br, bg_c, bb), _ in Counter(flat_buckets).most_common(3):
            tr, tg, tb = br + 4, bg_c + 4, bb + 4
            for tol in (5, 10):
                color_mask = [
                    p[3] >= 128
                    and abs(p[0] - tr) <= tol
                    and abs(p[1] - tg) <= tol
                    and abs(p[2] - tb) <= tol
                    for p in pixels
                ]
                res = _find_boxes_from_mask(color_mask, mw, mh)
                if res:
                    return res
    return None


@router.post("")
async def create_frame(
    name: str = Form(...),
    slug: Optional[str] = Form(default=None),
    description: str = Form(""),
    sort_order: Optional[int] = Form(default=None),
    slots_json: str = Form(json.dumps(DEFAULT_SLOTS)),
    bg_file: UploadFile = File(...),
    overlay_file: Optional[UploadFile] = File(default=None),
    thumb_file: Optional[UploadFile] = File(default=None),
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    clean_slug = _generate_unique_slug(db, name, slug)

    try:
        parsed_slots = json.loads(slots_json)
        if not isinstance(parsed_slots, list) or len(parsed_slots) != 4:
            raise ValueError()
    except Exception:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="슬롯 JSON은 4개의 {x, y, w, h} 항목이어야 합니다.")

    frames_dir = get_settings().storage_path / "frames"
    bg_bytes = await bg_file.read()
    bg_name = f"{clean_slug}_bg.png"
    safe_join(frames_dir, bg_name).write_bytes(bg_bytes)

    ov_name = None
    ov_bytes: Optional[bytes] = None
    if overlay_file:
        ov_bytes = await overlay_file.read()
        ov_name = f"{clean_slug}_overlay.png"
        safe_join(frames_dir, ov_name).write_bytes(ov_bytes)

    if slots_json == json.dumps(DEFAULT_SLOTS):
        detected = _detect_four_slots(bg_bytes, ov_bytes)
        if detected:
            parsed_slots = detected

    th_name = f"{clean_slug}_thumb.png"
    if thumb_file:
        safe_join(frames_dir, th_name).write_bytes(await thumb_file.read())
    else:
        safe_join(frames_dir, th_name).write_bytes(_build_auto_thumbnail(bg_bytes, ov_bytes))

    if sort_order is None:
        max_order = db.query(func.max(Frame.sort_order)).scalar()
        resolved_sort_order = (int(max_order) + 1) if max_order is not None else 1
    else:
        resolved_sort_order = sort_order

    f = Frame(
        name=name.strip(),
        slug=clean_slug,
        description=description.strip(),
        bg_filename=bg_name,
        overlay_filename=ov_name,
        thumbnail_filename=th_name,
        slots_json=json.dumps(parsed_slots),
        is_active=True,
        sort_order=resolved_sort_order,
    )
    db.add(f)
    admin, _ = auth
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="frame_created", detail={"slug": clean_slug})
    db.commit()
    return {"id": f.id, "slug": f.slug}


@router.patch("/{frame_id}")
def update_frame(
    frame_id: int,
    payload: FrameUpdateRequest,
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    f = db.query(Frame).filter(Frame.id == frame_id).first()
    if not f:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="프레임을 찾을 수 없습니다.")
    if payload.name is not None:
        f.name = payload.name.strip()
    if payload.description is not None:
        f.description = payload.description.strip()
    if payload.is_active is not None:
        f.is_active = payload.is_active
    if payload.sort_order is not None:
        f.sort_order = payload.sort_order
    if payload.slots is not None:
        if len(payload.slots) != 4:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="슬롯은 4개여야 합니다.")
        f.slots_json = json.dumps(payload.slots)

    admin, _ = auth
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="frame_updated", target_id=str(f.id))
    db.commit()
    return {"ok": True}


@router.post("/{frame_id}/auto-slots")
def auto_detect_frame_slots(
    frame_id: int,
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    f = db.query(Frame).filter(Frame.id == frame_id).first()
    if not f:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="프레임을 찾을 수 없습니다.")
    frames_dir = get_settings().storage_path / "frames"
    bg_path = safe_join(frames_dir, f.bg_filename)
    if not bg_path.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="배경 프레임 파일이 없습니다.")
    bg_bytes = bg_path.read_bytes()
    ov_bytes = None
    if f.overlay_filename:
        ov_path = safe_join(frames_dir, f.overlay_filename)
        if ov_path.exists():
            ov_bytes = ov_path.read_bytes()
    detected = _detect_four_slots(bg_bytes, ov_bytes)
    if not detected:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="프레임 이미지에서 4개의 투명/회색 영역을 자동으로 찾지 못했습니다. X/Y/W/H를 직접 입력해 주세요.",
        )
    f.slots_json = json.dumps(detected)
    admin, _ = auth
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="frame_auto_slots", target_id=str(f.id))
    db.commit()
    return {"ok": True, "slots": detected}


@router.post("/{frame_id}/assets")
async def replace_frame_assets(
    frame_id: int,
    bg_file: Optional[UploadFile] = File(default=None),
    overlay_file: Optional[UploadFile] = File(default=None),
    thumb_file: Optional[UploadFile] = File(default=None),
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    f = db.query(Frame).filter(Frame.id == frame_id).first()
    if not f:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="프레임을 찾을 수 없습니다.")
    frames_dir = get_settings().storage_path / "frames"
    if bg_file:
        bg_name = f"{f.slug}_bg.png"
        safe_join(frames_dir, bg_name).write_bytes(await bg_file.read())
        f.bg_filename = bg_name
    if overlay_file:
        ov_name = f"{f.slug}_overlay.png"
        safe_join(frames_dir, ov_name).write_bytes(await overlay_file.read())
        f.overlay_filename = ov_name
    if thumb_file:
        th_name = f"{f.slug}_thumb.png"
        safe_join(frames_dir, th_name).write_bytes(await thumb_file.read())
        f.thumbnail_filename = th_name

    admin, _ = auth
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="frame_assets_replaced", target_id=str(f.id))
    db.commit()
    return {"ok": True}


@router.get("/{frame_id}/preview-sample")
def preview_frame_with_samples(
    frame_id: int,
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    f = db.query(Frame).filter(Frame.id == frame_id).first()
    if not f:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="프레임을 찾을 수 없습니다.")
    frames_dir = get_settings().storage_path / "frames"
    bg_path = safe_join(frames_dir, f.bg_filename)
    ov_path = safe_join(frames_dir, f.overlay_filename) if f.overlay_filename else None
    slots = json.loads(f.slots_json)

    canvas_img = Image.new("RGBA", (1200, 1800), (255, 255, 255, 255))
    if bg_path.exists():
        with Image.open(bg_path) as bg:
            canvas_img.alpha_composite(bg.convert("RGBA").resize((1200, 1800), Image.Resampling.LANCZOS))

    sample_colors = [(59, 130, 246, 255), (16, 185, 129, 255), (245, 158, 11, 255), (139, 92, 246, 255)]
    draw = ImageDraw.Draw(canvas_img)
    for idx, s in enumerate(slots[:4]):
        x, y, w, h = int(s["x"]), int(s["y"]), int(s["w"]), int(s["h"])
        draw.rectangle([x, y, x + w, y + h], fill=sample_colors[idx % 4])
        draw.text((x + w // 2, y + h // 2), f"SAMPLE {idx + 1}", fill=(255, 255, 255, 255), anchor="mm")

    if ov_path and ov_path.exists():
        with Image.open(ov_path) as ov:
            canvas_img.alpha_composite(ov.convert("RGBA").resize((1200, 1800), Image.Resampling.LANCZOS))

    thumb = canvas_img.convert("RGB").resize((400, 600), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    thumb.save(buf, format="PNG")
    return Response(content=buf.getvalue(), media_type="image/png", headers={"Cache-Control": "no-store"})


@router.delete("/{frame_id}")
def delete_frame(
    frame_id: int,
    auth: Tuple[Admin, AdminSession] = Depends(require_reauth),
    db: Session = Depends(get_db),
):
    admin, sess = auth
    f = db.query(Frame).filter(Frame.id == frame_id).first()
    if not f:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="프레임을 찾을 수 없습니다.")
    frames_dir = get_settings().storage_path / "frames"
    for fname in (f.bg_filename, f.overlay_filename, f.thumbnail_filename):
        if fname:
            try:
                p = safe_join(frames_dir, fname)
                if p.exists():
                    p.unlink()
            except Exception:
                pass
    slug = f.slug
    db.delete(f)
    admin, _ = auth
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="frame_deleted", detail={"slug": slug})
    db.commit()
    return {"ok": True}
