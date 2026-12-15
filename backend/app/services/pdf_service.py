from __future__ import annotations

import io
import random
from pathlib import Path
from typing import List, Optional, Tuple

import qrcode
from PIL import Image
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

from app.core.config import get_settings
from app.models import Ticket, TicketPrintConfig

_FONTS_REGISTERED = False
_FONT_REGULAR = "Helvetica"
_FONT_BOLD = "Helvetica-Bold"

_PASTEL_HEADER_PALETTE: List[Tuple[Tuple[float, float, float], Tuple[float, float, float]]] = [
    ((0.90, 0.96, 1.00), (0.78, 0.89, 0.97)),  # sky blue
    ((0.90, 0.98, 0.95), (0.76, 0.91, 0.85)),  # mint
    ((0.94, 0.92, 0.99), (0.83, 0.79, 0.94)),  # lavender
    ((1.00, 0.94, 0.90), (0.96, 0.83, 0.76)),  # peach
    ((0.99, 0.97, 0.89), (0.93, 0.88, 0.74)),  # buttercream
    ((0.99, 0.92, 0.95), (0.94, 0.80, 0.86)),  # rose
    ((0.91, 0.94, 1.00), (0.79, 0.84, 0.96)),  # periwinkle
]


def _ensure_korean_fonts() -> Tuple[str, str]:
    global _FONTS_REGISTERED, _FONT_REGULAR, _FONT_BOLD
    if _FONTS_REGISTERED:
        return _FONT_REGULAR, _FONT_BOLD

    assets_fonts = Path(__file__).resolve().parents[2] / "assets" / "fonts"
    reg_candidates = [
        assets_fonts / "NanumGothic.ttf",
        Path("/usr/share/fonts/truetype/nanum/NanumGothic.ttf"),
        Path("C:/Windows/Fonts/malgun.ttf"),
    ]
    bold_candidates = [
        assets_fonts / "NanumGothicBold.ttf",
        Path("/usr/share/fonts/truetype/nanum/NanumGothicBold.ttf"),
        Path("C:/Windows/Fonts/malgunbd.ttf"),
    ]

    for p in reg_candidates:
        if p.exists():
            try:
                pdfmetrics.registerFont(TTFont("CodeonKR", str(p)))
                _FONT_REGULAR = "CodeonKR"
                break
            except Exception:
                pass

    for p in bold_candidates:
        if p.exists():
            try:
                pdfmetrics.registerFont(TTFont("CodeonKR-Bold", str(p)))
                _FONT_BOLD = "CodeonKR-Bold"
                break
            except Exception:
                pass

    if _FONT_BOLD == "Helvetica-Bold" and _FONT_REGULAR == "CodeonKR":
        _FONT_BOLD = "CodeonKR"

    _FONTS_REGISTERED = True
    return _FONT_REGULAR, _FONT_BOLD


def _layout_grid(layout_type: str) -> Tuple[int, int]:
    if layout_type == "6":
        return 2, 3
    if layout_type == "10":
        return 2, 5
    return 2, 2


def _make_qr_image_reader(data: str) -> ImageReader:
    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=8,
        border=3,  # Quiet Zone
    )
    qr.add_data(data)
    qr.make(fit=True)
    img = qr.make_image(fill_color="black", back_color="white").convert("RGB")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    buf.seek(0)
    return ImageReader(buf)


def _cell_rect(
    cfg: TicketPrintConfig,
    col: int,
    row: int,
    cols: int,
    rows: int,
    offset_x_mm: float = 0.0,
    offset_y_mm: float = 0.0,
) -> Tuple[float, float, float, float]:
    page_w, page_h = A4
    ml = cfg.margin_left_mm * mm
    mr = cfg.margin_right_mm * mm
    mt = cfg.margin_top_mm * mm
    mb = cfg.margin_bottom_mm * mm
    gap = cfg.cut_gap_mm * mm

    usable_w = page_w - ml - mr - gap * (cols - 1)
    usable_h = page_h - mt - mb - gap * (rows - 1)
    cell_w = usable_w / cols
    cell_h = usable_h / rows

    x = ml + col * (cell_w + gap) + offset_x_mm * mm
    # ReportLab origin is bottom-left; row=0 is top row
    y = page_h - mt - (row + 1) * cell_h - row * gap + offset_y_mm * mm
    return x, y, cell_w, cell_h


def _draw_cut_lines(c: canvas.Canvas, x: float, y: float, w: float, h: float) -> None:
    c.saveState()
    c.setStrokeColorRGB(0.72, 0.72, 0.72)
    c.setLineWidth(0.5)
    c.setDash(3, 3)
    c.rect(x, y, w, h, stroke=1, fill=0)
    c.restoreState()


def _draw_front_cell(
    c: canvas.Canvas,
    ticket: Ticket,
    x: float,
    y: float,
    w: float,
    h: float,
    layout_type: str,
    base_url: str,
    font_reg: str,
    font_bold: str,
    show_cut_lines: bool,
    header_color: bool = True,
) -> None:
    if show_cut_lines:
        _draw_cut_lines(c, x, y, w, h)

    c.saveState()
    cx = x + w / 2.0
    is_compact = layout_type == "10"
    is_med = layout_type == "6"

    # Outer inner border
    pad = 3 * mm if is_compact else 4.5 * mm
    inner_x = x + pad
    inner_y = y + pad
    inner_w = w - 2 * pad
    inner_h = h - 2 * pad

    if header_color:
        # Subtle random pastel header tint clipped inside the rounded border
        fill_rgb, line_rgb = random.choice(_PASTEL_HEADER_PALETTE)
        header_h = (11.8 * mm) if is_compact else (14.5 * mm if is_med else 17.5 * mm)
        clip_path = c.beginPath()
        clip_path.roundRect(inner_x, inner_y, inner_w, inner_h, 2.5 * mm)
        c.saveState()
        c.clipPath(clip_path, stroke=0, fill=0)
        c.setFillColorRGB(*fill_rgb)
        c.rect(inner_x, inner_y + inner_h - header_h, inner_w, header_h, stroke=0, fill=1)
        c.setStrokeColorRGB(*line_rgb)
        c.setLineWidth(0.5)
        c.line(inner_x, inner_y + inner_h - header_h, inner_x + inner_w, inner_y + inner_h - header_h)
        c.restoreState()

    c.setStrokeColorRGB(0.15, 0.15, 0.17)
    c.setLineWidth(0.9)
    c.roundRect(inner_x, inner_y, inner_w, inner_h, 2.5 * mm, stroke=1, fill=0)

    if is_compact:
        # 10-up horizontal-friendly card layout
        c.setFont(font_bold, 9.5)
        c.drawString(x + pad + 3 * mm, y + h - pad - 5.5 * mm, "CODEON 코드온 포토부스")
        c.setFont(font_reg, 7)
        c.setFillColorRGB(0.35, 0.35, 0.4)
        c.drawString(x + pad + 3 * mm, y + h - pad - 9.5 * mm, "2026.12.24 동아리 발표회")
        c.setFillColorRGB(0, 0, 0)

        if ticket.is_claim_only:
            c.setFont(font_bold, 10)
            c.drawString(x + pad + 3 * mm, y + h / 2, "사진 수령 전용 티켓")
            c.setFont(font_reg, 8)
            c.drawString(x + pad + 3 * mm, y + pad + 5 * mm, f"관리번호: {ticket.management_no}")
        else:
            qr_size = min(h - 2 * pad - 4 * mm, 26 * mm)
            qr_x = x + w - pad - qr_size - 3 * mm
            qr_y = y + (h - qr_size) / 2.0
            qr_reader = _make_qr_image_reader(f"{base_url.rstrip('/')}/?t={ticket.qr_token}")
            c.drawImage(qr_reader, qr_x, qr_y, width=qr_size, height=qr_size, preserveAspectRatio=True)

            c.setFont(font_reg, 7.5)
            c.drawString(x + pad + 3 * mm, y + h / 2 + 2.5 * mm, "촬영 코드")
            c.setFont(font_bold, 11.5)
            c.drawString(x + pad + 3 * mm, y + h / 2 - 3 * mm, ticket.capture_code)
            c.setFont(font_reg, 6.8)
            c.setFillColorRGB(0.3, 0.3, 0.35)
            c.drawString(x + pad + 3 * mm, y + pad + 3.5 * mm, "QR 스캔 또는 코드 입력")
    else:
        # 4-up or 6-up vertical card layout
        title_size = 13 if not is_med else 11
        sub_size = 9.5 if not is_med else 8.5
        qr_size = (36 * mm) if not is_med else (27 * mm)

        c.setFont(font_bold, title_size)
        c.drawCentredString(cx, y + h - pad - 8 * mm, "CODEON")
        c.setFont(font_bold, sub_size)
        c.drawCentredString(cx, y + h - pad - 13 * mm, "코드온 포토부스")

        if ticket.is_claim_only:
            c.setFont(font_bold, 12)
            c.drawCentredString(cx, y + h * 0.52, "사진 수령 전용 티켓")
            c.setFont(font_reg, 8.5)
            c.drawCentredString(cx, y + h * 0.44, "촬영 권한이 없는 재발급 수령권입니다.")
            c.setFont(font_bold, 11)
            c.drawCentredString(cx, y + h * 0.34, ticket.management_no)
        else:
            qr_y = y + h * 0.44 if not is_med else y + h * 0.40
            qr_reader = _make_qr_image_reader(f"{base_url.rstrip('/')}/?t={ticket.qr_token}")
            c.drawImage(qr_reader, cx - qr_size / 2.0, qr_y, width=qr_size, height=qr_size, preserveAspectRatio=True)

            c.setFont(font_reg, 8.5 if not is_med else 7.5)
            c.setFillColorRGB(0.35, 0.35, 0.4)
            c.drawCentredString(cx, qr_y - 4.5 * mm, "촬영용 QR")
            c.setFillColorRGB(0, 0, 0)

            c.setFont(font_reg, 8.5 if not is_med else 7.5)
            c.drawCentredString(cx, qr_y - 11 * mm, "촬영 코드")
            c.setFont(font_bold, 15 if not is_med else 12.5)
            c.drawCentredString(cx, qr_y - 17 * mm, ticket.capture_code)

            c.setFont(font_reg, 8 if not is_med else 7)
            c.setFillColorRGB(0.25, 0.25, 0.3)
            c.drawCentredString(cx, y + pad + 10.5 * mm, "QR을 스캔하거나 촬영 코드를 입력해주세요.")

        c.setFont(font_reg, 7.5)
        c.setFillColorRGB(0.4, 0.4, 0.45)
        c.drawCentredString(cx, y + pad + 4.5 * mm, "2026.12.24 동아리 발표회")

    c.restoreState()


def _draw_back_cell(
    c: canvas.Canvas,
    ticket: Ticket,
    x: float,
    y: float,
    w: float,
    h: float,
    layout_type: str,
    font_reg: str,
    font_bold: str,
    show_cut_lines: bool,
    rotate_180: bool = False,
) -> None:
    if show_cut_lines:
        _draw_cut_lines(c, x, y, w, h)

    c.saveState()
    if rotate_180:
        c.translate(x + w, y + h)
        c.rotate(180)
        x, y = 0.0, 0.0

    cx = x + w / 2.0
    is_compact = layout_type == "10"
    is_med = layout_type == "6"
    pad = 3 * mm if is_compact else 4.5 * mm

    c.setStrokeColorRGB(0.25, 0.25, 0.28)
    c.setLineWidth(0.7)
    c.roundRect(x + pad, y + pad, w - 2 * pad, h - 2 * pad, 2.5 * mm, stroke=1, fill=0)

    if is_compact:
        # 10-up back layout with ballpoint-pen write-in box for 공개 대기번호
        c.setFont(font_bold, 9.0)
        c.drawString(x + pad + 3 * mm, y + h - pad - 4.8 * mm, "포토부스 이용 안내")
        c.setFont(font_reg, 6.8)
        lines = [
            "01. 앞면 QR 스캔 또는 촬영 코드 입력",
            "02. 네 컷을 찍어요. 한 번 다시 찍을 수 있어요.",
            "03. 인화 매수를 선택하고 대기번호를 확인해 주세요.",
            "· 1팀 1매 사용 | 재사용 불가 | 수령 시 제시",
        ]
        ly = y + h - pad - 9.2 * mm
        for line in lines:
            c.drawString(x + pad + 3 * mm, ly, line)
            ly -= 3.5 * mm

        # Ballpoint-pen write-in box on right side (clear of management_no & cut lines)
        box_w = 24 * mm
        box_h = 11 * mm
        box_x = x + w - pad - box_w - 2.5 * mm
        box_y = y + h - pad - box_h - 3 * mm
        c.setStrokeColorRGB(0.2, 0.2, 0.2)
        c.setLineWidth(0.7)
        c.roundRect(box_x, box_y, box_w, box_h, 1.5 * mm, stroke=1, fill=0)
        c.setFont(font_reg, 6.5)
        c.drawString(box_x + 1.8 * mm, box_y + box_h - 3.6 * mm, "공개 대기번호")
        c.setFont(font_bold, 9.5)
        c.drawRightString(box_x + box_w - 2 * mm, box_y + 2.2 * mm, "번")

        c.setFont(font_reg, 6.8)
        c.drawString(x + pad + 3 * mm, y + pad + 3.2 * mm, "사진을 받을 때 실물 티켓을 보여주세요.")
        c.setFont(font_bold, 10.0)
        c.drawRightString(x + w - pad - 3 * mm, y + pad + 3.2 * mm, f"{ticket.management_no}")
    else:
        top_y = y + h - pad - (10.5 * mm if not is_med else 9.0 * mm)
        c.setFont(font_bold, 12.2 if not is_med else 10.0)
        c.drawCentredString(cx, top_y, "포토부스 이용 안내")

        step_font = 8.2 if not is_med else 6.8
        line_gap = 5.0 * mm if not is_med else 3.6 * mm
        steps = [
            "01. 앞면의 QR을 스캔하거나 촬영 코드를 입력해 주세요.",
            "02. 대표 수령인 정보를 입력한 후 프레임을 선택해 주세요.",
            "03. 6컷을 찍은 뒤 마음에 드는 4컷을 골라 주세요.",
            "04. 인화 매수를 선택하고 대기번호를 확인해 주세요.",
        ]
        cur_y = top_y - (8.5 * mm if not is_med else 6.0 * mm)
        c.setFont(font_reg, step_font)
        for st in steps:
            c.drawString(x + pad + 4 * mm, cur_y, st)
            cur_y -= line_gap

        cur_y -= 2.0 * mm
        c.setStrokeColorRGB(0.8, 0.8, 0.82)
        c.line(x + pad + 4 * mm, cur_y, x + w - pad - 4 * mm, cur_y)
        cur_y -= (6.5 * mm if not is_med else 4.5 * mm)

        c.setFont(font_bold, 10.2 if not is_med else 8.2)
        c.drawCentredString(cx, cur_y, "이용 시 유의사항")
        cur_y -= (5.8 * mm if not is_med else 4.0 * mm)

        notices = [
            "· 티켓 1장당 한 팀 이용 가능 (재사용 불가)",
            "· 사진을 받을 때 실물 티켓을 운영진에게 보여주세요.",
            "· 완성 사진은 photo.cdoeroom.cloud/share 에서 다운 가능",
            "· 문제가 발생하면 운영진에게 문의해 주세요.",
        ]
        c.setFont(font_reg, 8.3 if not is_med else 6.8)
        for nt in notices:
            c.drawString(x + pad + 4.5 * mm, cur_y, nt)
            cur_y -= (5.0 * mm if not is_med else 3.5 * mm)

        div_y = y + pad + (31 * mm if not is_med else 22 * mm)
        c.setStrokeColorRGB(0.8, 0.8, 0.82)
        c.line(x + pad + 4 * mm, div_y, x + w - pad - 4 * mm, div_y)

        # Left: 티켓 관리번호 | Right: 공개 대기번호 필기 영역 (QA-11)
        left_cx = x + w * 0.27
        c.setFont(font_reg, 8.2 if not is_med else 7.0)
        c.setFillColorRGB(0.35, 0.35, 0.4)
        c.drawCentredString(left_cx, div_y - 5.0 * mm, "티켓 관리번호")
        c.setFillColorRGB(0, 0, 0)
        c.setFont(font_bold, 13.5 if not is_med else 10.8)
        c.drawCentredString(left_cx, div_y - 11.5 * mm, ticket.management_no)

        box_w = 38 * mm if not is_med else 30 * mm
        box_h = 14.5 * mm if not is_med else 11 * mm
        box_x = x + w - pad - box_w - 3.5 * mm
        box_y = div_y - box_h - 3 * mm
        c.setStrokeColorRGB(0.25, 0.25, 0.28)
        c.setLineWidth(0.8)
        c.roundRect(box_x, box_y, box_w, box_h, 2 * mm, stroke=1, fill=0)
        c.setFont(font_reg, 7.2 if not is_med else 6.2)
        c.drawString(box_x + 2.5 * mm, box_y + box_h - 4.2 * mm, "공개 대기번호 (운영진 기입)")
        c.setFont(font_bold, 11.5 if not is_med else 9.5)
        c.drawRightString(box_x + box_w - 3 * mm, box_y + 2.5 * mm, "번")

        c.setFont(font_reg, 8.2 if not is_med else 7.2)
        c.setFillColorRGB(0.4, 0.4, 0.45)
        c.drawCentredString(cx, y + pad + 3.5 * mm, "운영 | 코드온")

    c.restoreState()


def generate_tickets_pdf(
    tickets: List[Ticket],
    cfg: TicketPrintConfig,
    mode: str = "duplex",  # duplex | front_only | back_only
    base_url: Optional[str] = None,
    front_offset_x_mm: float = 0.0,
    front_offset_y_mm: float = 0.0,
    header_color: bool = True,
) -> bytes:
    font_reg, font_bold = _ensure_korean_fonts()
    resolved_base_url = base_url or get_settings().BASE_URL
    cols, rows = _layout_grid(cfg.layout_type)
    per_page = cols * rows

    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    c.setTitle(f"CODEON-PHOTOBOOTH-TICKETS-{cfg.layout_type}UP")

    chunks = [tickets[i : i + per_page] for i in range(0, len(tickets), per_page)]
    if not chunks:
        chunks = [[]]

    for chunk in chunks:
        # Front page
        if mode in ("duplex", "front_only"):
            for idx, ticket in enumerate(chunk):
                col = idx % cols
                row = idx // cols
                x, y, w, h = _cell_rect(
                    cfg, col, row, cols, rows, offset_x_mm=front_offset_x_mm, offset_y_mm=front_offset_y_mm
                )
                _draw_front_cell(
                    c,
                    ticket,
                    x,
                    y,
                    w,
                    h,
                    cfg.layout_type,
                    resolved_base_url,
                    font_reg,
                    font_bold,
                    cfg.show_cut_lines,
                    header_color=header_color,
                )
            c.showPage()

        # Back page
        if mode in ("duplex", "back_only"):
            rotate_180 = cfg.duplex_mode == "short_edge"
            for idx, ticket in enumerate(chunk):
                col = idx % cols
                row = idx // cols
                if cfg.duplex_mode == "short_edge":
                    b_col = col
                    b_row = (rows - 1) - row
                else:
                    # long_edge
                    b_col = (cols - 1) - col
                    b_row = row

                x, y, w, h = _cell_rect(
                    cfg, b_col, b_row, cols, rows, offset_x_mm=cfg.back_offset_x_mm, offset_y_mm=cfg.back_offset_y_mm
                )
                _draw_back_cell(
                    c, ticket, x, y, w, h, cfg.layout_type, font_reg, font_bold, cfg.show_cut_lines, rotate_180=rotate_180
                )
            c.showPage()

    c.save()
    buf.seek(0)
    return buf.getvalue()


def generate_alignment_test_pdf(cfg: TicketPrintConfig) -> bytes:
    font_reg, font_bold = _ensure_korean_fonts()
    cols, rows = _layout_grid(cfg.layout_type)
    per_page = cols * rows

    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    c.setTitle(f"CODEON-ALIGNMENT-TEST-{cfg.layout_type}UP")

    def draw_crosshair(x: float, y: float, w: float, h: float, label: str, side: str) -> None:
        _draw_cut_lines(c, x, y, w, h)
        cx, cy = x + w / 2.0, y + h / 2.0
        c.saveState()
        c.setStrokeColorRGB(0.1, 0.1, 0.1)
        c.setLineWidth(0.8)
        # Center crosshairs
        c.line(cx - 10 * mm, cy, cx + 10 * mm, cy)
        c.line(cx, cy - 10 * mm, cx, cy + 10 * mm)
        c.circle(cx, cy, 4 * mm, stroke=1, fill=0)

        # Ruler ticks around center (1mm & 5mm)
        for d in range(-10, 11):
            tick = 2.5 * mm if d % 5 == 0 else 1.2 * mm
            c.line(cx + d * mm, cy - tick, cx + d * mm, cy + tick)
            c.line(cx - tick, cy + d * mm, cx + tick, cy + d * mm)

        c.setFont(font_bold, 11)
        c.drawCentredString(cx, cy + 14 * mm, f"{side} | {label}")
        c.setFont(font_reg, 8)
        c.drawCentredString(
            cx,
            cy - 15 * mm,
            f"레이아웃:{cfg.layout_type}매 | 넘김:{cfg.duplex_mode} | 보정 X:{cfg.back_offset_x_mm}mm Y:{cfg.back_offset_y_mm}mm",
        )
        c.restoreState()

    # Front
    for idx in range(per_page):
        col, row = idx % cols, idx // cols
        x, y, w, h = _cell_rect(cfg, col, row, cols, rows)
        draw_crosshair(x, y, w, h, f"CELL-{idx + 1:02d}", "앞면(FRONT)")
    c.showPage()

    # Back
    for idx in range(per_page):
        col, row = idx % cols, idx // cols
        if cfg.duplex_mode == "short_edge":
            b_col, b_row = col, (rows - 1) - row
        else:
            b_col, b_row = (cols - 1) - col, row
        x, y, w, h = _cell_rect(
            cfg, b_col, b_row, cols, rows, offset_x_mm=cfg.back_offset_x_mm, offset_y_mm=cfg.back_offset_y_mm
        )
        draw_crosshair(x, y, w, h, f"CELL-{idx + 1:02d}", "뒷면(BACK)")
    c.showPage()

    c.save()
    buf.seek(0)
    return buf.getvalue()
