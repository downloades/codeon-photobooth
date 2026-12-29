from __future__ import annotations

import csv
import io
import shutil
import sqlite3
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from openpyxl import Workbook
from pydantic import BaseModel, Field
from sqlalchemy import asc, desc, func, text
from sqlalchemy.orm import Session, joinedload

from app.core.config import get_settings
from app.core.database import get_db, immediate_tx
from app.core.deps import get_current_admin, require_reauth, require_super_admin, verify_display_token
from app.core.reset_lock import set_db_resetting
from app.core.security import generate_secure_token, iso_utc, mask_name, mask_phone, mask_student_id, safe_join
from app.models import (
    Admin,
    AdminNote,
    AdminSession,
    AuditLog,
    CapturedPhoto,
    CaptureSession,
    ClaimRecord,
    ContactRecord,
    ErrorLog,
    FinalPhoto,
    Frame,
    Inquiry,
    InventoryReservation,
    InventoryTransaction,
    PrintAgent,
    PrintInventory,
    PrintJob,
    PrintJobEvent,
    PrintJobUnit,
    PrintOrder,
    Recipient,
    RetiredIdentifier,
    SystemSetting,
    Ticket,
    TicketBatch,
    TicketReissue,
)
from app.services.audit_service import log_audit, reconcile_system_health, resolve_errors
from app.services.device_presence import get_connected_devices, record_device_presence
from app.services.bootstrap_service import ensure_bootstrap_data
from app.services.inventory_service import consume_printed_sheets, get_inventory_summary, release_reservation
from app.services.print_readiness import estimate_queue_wait_seconds, estimate_seconds_per_sheet, get_equipment_readiness
from app.services.settings_service import (
    DEFAULT_SYSTEM_SETTINGS,
    apply_auto_close_if_due,
    get_all_settings,
    get_setting,
    sanitize_share_contact_channels,
    set_settings,
)

router = APIRouter(tags=["admin-ops"])


class RestockRequest(BaseModel):
    quantity: int = Field(..., ge=1, le=5000)
    note: Optional[str] = Field(default=None, max_length=255)


class DefectiveRequest(BaseModel):
    quantity: int = Field(..., ge=1, le=500)
    note: Optional[str] = Field(default=None, max_length=255)


class AdjustInventoryRequest(BaseModel):
    initial_quantity: Optional[int] = Field(default=None, ge=0, le=10000)
    added_quantity: Optional[int] = Field(default=None, ge=0, le=10000)
    emergency_reserve: Optional[int] = Field(default=None, ge=0, le=1000)
    low_warning_threshold: Optional[int] = Field(default=None, ge=0, le=1000)
    critical_warning_threshold: Optional[int] = Field(default=None, ge=0, le=1000)
    note: Optional[str] = Field(default=None, max_length=255)


class ClaimRequest(BaseModel):
    delivered_copies: int = Field(..., ge=1, le=20)
    claimed_by_info: Optional[str] = Field(default="본인 확인 완료", max_length=120)


class NoteRequest(BaseModel):
    content: str = Field(..., min_length=1, max_length=1000)
    is_important: bool = False


class FlagsRequest(BaseModel):
    is_important: Optional[bool] = None
    is_lost: Optional[bool] = None
    is_void: Optional[bool] = None
    status: Optional[str] = Field(default=None, pattern="^(normal|used|void)$")
    capture_status: Optional[str] = Field(default=None, pattern="^(not_started|in_progress|completed|needs_check)$")
    distribution_status: Optional[str] = Field(default=None, pattern="^(undistributed|distributed)$")


class ContactRequest(BaseModel):
    contact_status: str = Field(..., pattern="^(needed|contacted|unreachable|scheduled|claimed)$")
    note: Optional[str] = Field(default=None, max_length=500)


_DISPLAY_TEST_STARTED_AT: Optional[float] = None


def _get_display_test_stage(ready_keep_minutes: int = 5) -> Optional[str]:
    global _DISPLAY_TEST_STARTED_AT
    if _DISPLAY_TEST_STARTED_AT is None:
        return None
    elapsed = time.monotonic() - _DISPLAY_TEST_STARTED_AT
    if elapsed < 3.0:
        return "queued"
    if elapsed < 6.0:
        return "printing"
    ready_end = 6.0 + max(1, ready_keep_minutes) * 60.0
    if elapsed < ready_end:
        return "ready"
    _DISPLAY_TEST_STARTED_AT = None
    return None


@router.post("/api/admin/display/test-sequence")
def start_display_test_sequence(
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    global _DISPLAY_TEST_STARTED_AT
    _DISPLAY_TEST_STARTED_AT = time.monotonic()
    callout_sec = int(get_setting(db, "display_callout_seconds", 5))
    keep_min = int(get_setting(db, "display_ready_keep_minutes", 5))
    return {
        "ok": True,
        "queue_no": "TEST번",
        "timeline": f"0~3초 인화 대기 → 3~6초 인화 중 → 6초 시점 수령 가능(음성 + {callout_sec}초 오버레이) → {keep_min if keep_min > 0 else 5}분 후 자동 제거",
    }


@router.get("/api/display/status")
def display_board_status(
    request: Request,
    _token: str = Depends(verify_display_token),
    db: Session = Depends(get_db),
):
    record_device_presence("display", request, step="live")
    op_status = get_setting(db, "operation_status", "accepting")
    readiness = get_equipment_readiness(db)
    sec_per_sheet = estimate_seconds_per_sheet(db)

    show_test_orders = bool(get_setting(db, "display_show_test_orders", True))
    orders_query = (
        db.query(PrintOrder)
        .options(joinedload(PrintOrder.ticket).joinedload(Ticket.claim_record))
    )
    if not show_test_orders:
        orders_query = orders_query.filter(PrintOrder.is_test.is_(False), PrintOrder.is_mock.is_(False))
    orders = orders_query.order_by(asc(PrintOrder.priority), asc(PrintOrder.id)).all()

    ready: List[str] = []
    printing: List[str] = []
    queued: List[str] = []
    pending_sheets = 0

    now = datetime.now(timezone.utc)
    keep_min = int(get_setting(db, "display_ready_keep_minutes", 5))
    hide_on_claim = bool(get_setting(db, "display_hide_on_claim", True))

    for o in orders:
        if not o.ticket or not o.ticket.display_queue_no:
            continue
        cr = o.ticket.claim_record
        if hide_on_claim and cr and cr.status == "claimed":
            continue
        qno = o.ticket.display_queue_no
        if o.status == "completed":
            if keep_min > 0 and o.completed_at:
                comp = o.completed_at.replace(tzinfo=timezone.utc) if o.completed_at.tzinfo is None else o.completed_at
                if (now - comp) > timedelta(minutes=keep_min):
                    continue
            ready.append(qno)
        elif o.status in ("preparing", "printing"):
            printing.append(qno)
            pending_sheets += max(0, o.requested_copies - o.confirmed_copies - o.failed_copies)
        elif o.status == "queued":
            queued.append(qno)
            pending_sheets += max(0, o.requested_copies - o.confirmed_copies - o.failed_copies)

    test_stage = _get_display_test_stage(keep_min)
    if test_stage == "queued":
        queued.append("TEST번")
    elif test_stage == "printing":
        printing.append("TEST번")
    elif test_stage == "ready":
        ready.append("TEST번")

    is_delayed = not readiness["print_ready"]
    est_wait = None if is_delayed else estimate_queue_wait_seconds(db, pending_sheets)
    return {
        "operation_status": op_status,
        "queue_paused": readiness["queue_paused"],
        "print_ready": readiness["print_ready"],
        "is_delayed": is_delayed,
        "delay_message": "인화가 지연되고 있어요. 안내는 운영진에게 문의해 주세요." if is_delayed else None,
        "ready": ready,
        "printing": printing,
        "queued": queued,
        "pending_sheets": pending_sheets,
        "sec_per_sheet": sec_per_sheet,
        "estimated_wait_seconds": est_wait,
        "poll_ms": int(get_setting(db, "poll_display_ms", 1000)),
        "callout_seconds": int(get_setting(db, "display_callout_seconds", 5)),
        "voice_name": str(get_setting(db, "display_voice_name", "")),
        "site_tab_title": str(get_setting(db, "site_tab_title", "코드온 포토부스 | CODEON PHOTOBOOTH")),
        "brand_en_name": str(get_setting(db, "brand_en_name", "CODEON PHOTOBOOTH")),
        "brand_ko_title": str(get_setting(db, "brand_ko_title", "")),
        "school_name": str(get_setting(db, "school_name", "치동고등학교")),
        "club_name": str(get_setting(db, "club_name", "코드온")),
        "server_time": now.isoformat(),
    }


@router.post("/api/admin/display-token/regenerate")
def regenerate_display_token(
    auth: Tuple[Admin, AdminSession] = Depends(require_reauth),
    db: Session = Depends(get_db),
):
    admin, sess = auth
    sess.reauth_until = None
    new_token = generate_secure_token(24)
    set_settings(db, {"display_device_token": new_token})
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="display_token_regenerated")
    db.commit()
    return {"display_device_token": new_token}


EDGE_TTS_VOICES = [
    {"id": "edge:ko-KR-SunHiNeural", "name": "선희 (한국어 여성 · Edge AI)", "voice": "ko-KR-SunHiNeural"},
    {"id": "edge:ko-KR-InJoonNeural", "name": "인준 (한국어 남성 · Edge AI)", "voice": "ko-KR-InJoonNeural"},
    {"id": "edge:ko-KR-HyunsuMultilingualNeural", "name": "현수 (한국어 남성 · 다국어 Edge AI)", "voice": "ko-KR-HyunsuMultilingualNeural"},
    {"id": "edge:en-US-AvaMultilingualNeural", "name": "Ava (다국어 여성 · Edge AI)", "voice": "en-US-AvaMultilingualNeural"},
    {"id": "edge:en-US-AndrewMultilingualNeural", "name": "Andrew (다국어 남성 · Edge AI)", "voice": "en-US-AndrewMultilingualNeural"},
    {"id": "edge:en-US-EmmaMultilingualNeural", "name": "Emma (다국어 여성 · Edge AI)", "voice": "en-US-EmmaMultilingualNeural"},
    {"id": "edge:en-US-BrianMultilingualNeural", "name": "Brian (다국어 남성 · Edge AI)", "voice": "en-US-BrianMultilingualNeural"},
]


async def _synthesize_edge_tts(text: str, voice_id: str) -> bytes:
    import edge_tts

    clean_voice = voice_id.removeprefix("edge:").strip() or "ko-KR-SunHiNeural"
    allowed = {v["voice"] for v in EDGE_TTS_VOICES}
    if clean_voice not in allowed:
        clean_voice = "ko-KR-SunHiNeural"
    comm = edge_tts.Communicate(text[:120], clean_voice)
    buf = io.BytesIO()
    async for chunk in comm.stream():
        if chunk["type"] == "audio":
            buf.write(chunk["data"])
    return buf.getvalue()


@router.get("/api/admin/display/voices")
def list_display_voices(_auth: Tuple[Admin, AdminSession] = Depends(get_current_admin)):
    return {"voices": EDGE_TTS_VOICES}


@router.get("/api/display/tts")
async def display_tts_audio(
    text: str = Query(..., min_length=1, max_length=120),
    voice: str = Query(default="edge:ko-KR-SunHiNeural"),
    _token: str = Depends(verify_display_token),
):
    try:
        audio_bytes = await _synthesize_edge_tts(text, voice)
        return Response(content=audio_bytes, media_type="audio/mpeg", headers={"Cache-Control": "no-store"})
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"음성 합성 실패: {exc}")


@router.get("/api/admin/tts/preview")
async def admin_tts_preview(
    text: str = Query(default="12번 완료되었습니다.", min_length=1, max_length=120),
    voice: str = Query(default="edge:ko-KR-SunHiNeural"),
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
):
    try:
        audio_bytes = await _synthesize_edge_tts(text, voice)
        return Response(content=audio_bytes, media_type="audio/mpeg", headers={"Cache-Control": "no-store"})
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"음성 합성 실패: {exc}")


@router.get("/api/admin/dashboard")
def admin_dashboard(
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    apply_auto_close_if_due(db)
    cfg = get_all_settings(db)
    inv = get_inventory_summary(db)

    total_tickets = db.query(func.count(Ticket.id)).filter(Ticket.is_test.is_(False)).scalar() or 0
    distributed_tickets = db.query(func.count(Ticket.id)).filter(Ticket.is_test.is_(False), Ticket.distribution_status == "distributed").scalar() or 0
    normal_tickets = db.query(func.count(Ticket.id)).filter(Ticket.is_test.is_(False), Ticket.status == "normal").scalar() or 0
    used_tickets = db.query(func.count(Ticket.id)).filter(Ticket.is_test.is_(False), Ticket.status == "used").scalar() or 0
    void_tickets = db.query(func.count(Ticket.id)).filter(Ticket.is_test.is_(False), Ticket.status == "void").scalar() or 0

    capturing_now = db.query(func.count(Ticket.id)).filter(Ticket.is_test.is_(False), Ticket.capture_status == "in_progress").scalar() or 0
    captured_done = db.query(func.count(Ticket.id)).filter(Ticket.is_test.is_(False), Ticket.capture_status == "completed").scalar() or 0
    retakes = (
        db.query(func.count(CaptureSession.id))
        .join(Ticket, CaptureSession.ticket_id == Ticket.id)
        .filter(Ticket.is_test.is_(False), CaptureSession.retake_count > 0)
        .scalar()
        or 0
    )

    total_requested = db.query(func.coalesce(func.sum(PrintOrder.requested_copies), 0)).filter(PrintOrder.is_test.is_(False)).scalar() or 0
    total_confirmed = db.query(func.coalesce(func.sum(PrintOrder.confirmed_copies), 0)).filter(PrintOrder.is_test.is_(False)).scalar() or 0
    total_failed = db.query(func.coalesce(func.sum(PrintOrder.failed_copies), 0)).filter(PrintOrder.is_test.is_(False)).scalar() or 0
    queued_copies = (
        db.query(func.coalesce(func.sum(PrintOrder.requested_copies - PrintOrder.confirmed_copies - PrintOrder.failed_copies), 0))
        .filter(PrintOrder.is_test.is_(False), PrintOrder.status.in_(["queued", "preparing", "printing", "needs_check"]))
        .scalar()
        or 0
    )

    claimed_cnt = (
        db.query(func.count(ClaimRecord.id))
        .join(Ticket, ClaimRecord.ticket_id == Ticket.id)
        .filter(Ticket.is_test.is_(False), ClaimRecord.status == "claimed")
        .scalar()
        or 0
    )
    unclaimed_cnt = max(0, used_tickets - claimed_cnt)

    reconcile_system_health(db, force=True)
    unresolved_errors = db.query(func.count(ErrorLog.id)).filter(ErrorLog.resolved.is_(False)).scalar() or 0
    unresolved_items = (
        db.query(ErrorLog)
        .filter(ErrorLog.resolved.is_(False))
        .order_by(desc(ErrorLog.id))
        .limit(50)
        .all()
    )
    now = datetime.now(timezone.utc)
    readiness = get_equipment_readiness(db)
    pending_orders_cnt = (
        db.query(func.count(PrintOrder.id))
        .filter(PrintOrder.is_test.is_(False), PrintOrder.status.in_(["queued", "preparing", "printing", "needs_check"]))
        .scalar()
        or 0
    )
    active_agent = (
        {
            "name": readiness["agent_name"],
            "is_online": readiness["agent_online"],
            "printer": readiness["printer_name"],
            "printer_status": readiness["printer_status"],
            "last_seen_at": readiness["last_seen_at"],
        }
        if readiness["agent_name"]
        else None
    )

    cost_per_sheet = int(cfg["cost_per_sheet"])
    return {
        "operation_status": cfg["operation_status"],
        "queue_paused": readiness["queue_paused"],
        "readiness": readiness,
        "pending_orders_count": int(pending_orders_cnt),
        "pending_sheets_warning_threshold": int(cfg.get("pending_sheets_warning_threshold", 5)),
        "auto_pause_on_printer_error": bool(cfg.get("auto_pause_on_printer_error", False)),
        "tickets": {
            "total": total_tickets,
            "distributed": distributed_tickets,
            "normal": normal_tickets,
            "used": used_tickets,
            "void": void_tickets,
        },
        "capture": {
            "in_progress": capturing_now,
            "completed": captured_done,
            "retakes": retakes,
        },
        "print": {
            "requested_copies": int(total_requested),
            "queued_copies": int(queued_copies),
            "confirmed_copies": int(total_confirmed),
            "failed_copies": int(total_failed),
            "estimated_cost": int(total_requested) * cost_per_sheet,
            "actual_cost": (inv["actual_used"] + inv["defective_used"]) * cost_per_sheet,
        },
        "claim": {
            "claimed": claimed_cnt,
            "unclaimed": unclaimed_cnt,
        },
        "inventory": inv,
        "agent": active_agent,
        "unresolved_errors": unresolved_errors,
        "unresolved_error_items": [
            {
                "id": e.id,
                "source": e.source,
                "code": e.code,
                "severity": e.severity,
                "message": e.message,
                "created_at": iso_utc(e.created_at),
            }
            for e in unresolved_items
        ],
        "poll_ms": int(cfg.get("poll_dashboard_ms", 2000)),
        "server_time": now.isoformat(),
    }


@router.get("/api/admin/inventory")
def get_inventory(
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    summary = get_inventory_summary(db)
    txs = db.query(InventoryTransaction).order_by(desc(InventoryTransaction.id)).limit(200).all()
    summary["transactions"] = [
        {
            "id": tx.id,
            "tx_type": tx.tx_type,
            "delta": tx.delta,
            "note": tx.note,
            "ticket_id": tx.ticket_id,
            "created_at": iso_utc(tx.created_at),
        }
        for tx in txs
    ]
    return summary


@router.post("/api/admin/inventory/restock")
def restock_inventory(
    payload: RestockRequest,
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    with immediate_tx(db):
        inv = db.query(PrintInventory).filter(PrintInventory.id == 1).first()
        inv.added_quantity += payload.quantity
        db.add(InventoryTransaction(tx_type="restock", delta=payload.quantity, admin_id=admin.id, note=payload.note or f"인화지 입고 +{payload.quantity}매"))
        log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="inventory_restock", detail={"qty": payload.quantity})
    return get_inventory_summary(db)


@router.post("/api/admin/inventory/defective")
def record_defective_inventory(
    payload: DefectiveRequest,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    with immediate_tx(db):
        consume_printed_sheets(db, count=payload.quantity, is_defective=True, admin_id=admin.id, note=payload.note or "수동 불량/폐기 기록")
        log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="inventory_defective", detail={"qty": payload.quantity})
    return get_inventory_summary(db)


@router.post("/api/admin/inventory/cartridge")
def replace_cartridge(
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    with immediate_tx(db):
        inv = db.query(PrintInventory).filter(PrintInventory.id == 1).first()
        inv.cartridge_replacements += 1
        inv.cartridge_used_since_replace = 0
        db.add(InventoryTransaction(tx_type="cartridge_change", delta=0, admin_id=admin.id, note=f"잉크 카트리지 교체 (#{inv.cartridge_replacements})"))
        log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="cartridge_replaced")
    return get_inventory_summary(db)


@router.put("/api/admin/inventory/settings")
def adjust_inventory_settings(
    payload: AdjustInventoryRequest,
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    with immediate_tx(db):
        inv = db.query(PrintInventory).filter(PrintInventory.id == 1).first()
        for field in ("initial_quantity", "added_quantity", "emergency_reserve", "low_warning_threshold", "critical_warning_threshold"):
            val = getattr(payload, field)
            if val is not None:
                setattr(inv, field, val)
        db.add(InventoryTransaction(tx_type="adjust", delta=0, admin_id=admin.id, note=payload.note or "재고 설정 조정"))
        log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="inventory_adjusted")
    return get_inventory_summary(db)


@router.post("/api/admin/tickets/{ticket_id}/claim")
def claim_ticket_photos(
    ticket_id: int,
    payload: ClaimRequest,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    with immediate_tx(db):
        t = db.query(Ticket).options(joinedload(Ticket.print_order), joinedload(Ticket.claim_record)).filter(Ticket.id == ticket_id).first()
        if not t:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="티켓을 찾을 수 없습니다.")
        if not t.print_order:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="인화 신청 내역이 없는 티켓입니다.")
        if t.claim_record and t.claim_record.status == "claimed":
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="이미 수령 완료된 티켓입니다.")

        confirmed = t.print_order.confirmed_copies
        already_delivered = t.claim_record.delivered_copies if t.claim_record else 0
        deliverable = max(0, confirmed - already_delivered)
        if deliverable <= 0:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"전달 가능한 인화 완료 사진이 없습니다. (실물 확인: {confirmed}매, 기전달: {already_delivered}매)",
            )
        if payload.delivered_copies > deliverable:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"전달 매수는 현재 전달 가능 수량({deliverable}매)을 초과할 수 없습니다.",
            )

        cr = t.claim_record or ClaimRecord(ticket_id=t.id)
        cr.delivered_copies = already_delivered + payload.delivered_copies
        cr.claimed_by_info = payload.claimed_by_info
        cr.handled_by_id = admin.id
        cr.claimed_at = datetime.now(timezone.utc)
        cr.status = "claimed" if cr.delivered_copies >= t.print_order.requested_copies else "partial"
        db.add(cr)
        if cr.status == "claimed":
            t.contact_status = "claimed"

        log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="photo_claimed", target_id=str(t.id), detail={"copies": payload.delivered_copies, "status": cr.status})
    return {"ok": True, "claim_status": cr.status, "delivered_copies": cr.delivered_copies}


@router.post("/api/admin/tickets/{ticket_id}/notes")
def add_ticket_note(
    ticket_id: int,
    payload: NoteRequest,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    t = db.query(Ticket).filter(Ticket.id == ticket_id).first()
    if not t:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="티켓을 찾을 수 없습니다.")
    note = AdminNote(ticket_id=t.id, author_id=admin.id, content=payload.content.strip(), is_important=payload.is_important)
    db.add(note)
    if payload.is_important:
        t.is_important = True
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="ticket_note_added", target_id=str(t.id))
    db.commit()
    return {"ok": True, "id": note.id}


@router.patch("/api/admin/tickets/{ticket_id}/flags")
def update_ticket_flags(
    ticket_id: int,
    payload: FlagsRequest,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, sess = auth
    t = db.query(Ticket).filter(Ticket.id == ticket_id).first()
    if not t:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="티켓을 찾을 수 없습니다.")
    if payload.is_void is False and (t.status == "void" or t.is_lost):
        if admin.role != "super_admin" or not sess.reauth_until or sess.reauth_until.replace(tzinfo=timezone.utc) <= datetime.now(timezone.utc):
            raise HTTPException(status_code=status.HTTP_428_PRECONDITION_REQUIRED, detail="티켓 무효 해제를 위해 총괄 관리자 비밀번호 재인증이 필요합니다.")
        sess.reauth_until = None
    if payload.status is not None and payload.status != "void" and (t.status == "void" or t.is_lost):
        if admin.role != "super_admin" or not sess.reauth_until or sess.reauth_until.replace(tzinfo=timezone.utc) <= datetime.now(timezone.utc):
            raise HTTPException(status_code=status.HTTP_428_PRECONDITION_REQUIRED, detail="티켓 무효 해제를 위해 총괄 관리자 비밀번호 재인증이 필요합니다.")
        sess.reauth_until = None
    if payload.is_lost is False and t.is_lost:
        if admin.role != "super_admin" or not sess.reauth_until or sess.reauth_until.replace(tzinfo=timezone.utc) <= datetime.now(timezone.utc):
            raise HTTPException(status_code=status.HTTP_428_PRECONDITION_REQUIRED, detail="티켓 분실 해제를 위해 총괄 관리자 비밀번호 재인증이 필요합니다.")
        sess.reauth_until = None
    if payload.is_important is not None:
        t.is_important = payload.is_important
    if payload.is_void is not None:
        if payload.is_void:
            t.status = "void"
            t.is_lost = False
            if not t.void_reason:
                t.void_reason = "운영진 무효 처리"
            t.void_by_id = admin.id
            t.void_at = datetime.now(timezone.utc)
        else:
            t.is_lost = False
            t.status = "used" if (t.used_at or t.capture_status == "completed") else "normal"
            t.void_reason = None
            t.void_by_id = None
            t.void_at = None
    if payload.is_lost is not None:
        t.is_lost = payload.is_lost
        if payload.is_lost:
            if t.status == "normal":
                t.status = "void"
                t.void_reason = "티켓 분실"
                t.void_by_id = admin.id
                t.void_at = datetime.now(timezone.utc)
        else:
            if t.status == "void":
                t.status = "used" if (t.used_at or t.capture_status == "completed") else "normal"
                t.void_reason = None
                t.void_by_id = None
                t.void_at = None
    if payload.status is not None:
        t.status = payload.status
        if payload.status == "void":
            if not t.void_reason:
                t.void_reason = "운영진 무효 처리"
            t.void_by_id = admin.id
            t.void_at = datetime.now(timezone.utc)
        else:
            t.is_lost = False
            t.void_reason = None
            t.void_by_id = None
            t.void_at = None
            if payload.status == "used" and not t.used_at:
                t.used_at = datetime.now(timezone.utc)
            elif payload.status == "normal":
                t.used_at = None
    if payload.capture_status is not None:
        t.capture_status = payload.capture_status
    if payload.distribution_status is not None:
        t.distribution_status = payload.distribution_status
        t.distributed_at = datetime.now(timezone.utc) if payload.distribution_status == "distributed" else None
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="ticket_flags_updated", target_id=str(t.id))
    db.commit()
    return {"ok": True}


@router.post("/api/admin/tickets/{ticket_id}/contacts")
def add_contact_record(
    ticket_id: int,
    payload: ContactRequest,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    t = db.query(Ticket).filter(Ticket.id == ticket_id).first()
    if not t:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="티켓을 찾을 수 없습니다.")
    rec = ContactRecord(ticket_id=t.id, contact_status=payload.contact_status, note=payload.note, handled_by_id=admin.id)
    t.contact_status = payload.contact_status
    db.add(rec)
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="contact_logged", target_id=str(t.id), detail={"status": payload.contact_status})
    db.commit()
    return {"ok": True}


@router.get("/api/admin/settings")
def get_admin_settings(
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    return get_all_settings(db)


_SETTING_MIN_INT: Dict[str, int] = {
    "countdown_seconds": 1,
    "shot_interval_seconds": 0,
    "capture_shot_count": 4,
    "max_retakes": 0,
    "default_print_copies": 1,
    "max_print_copies": 1,
    "pending_sheets_warning_threshold": 1,
    "cost_per_sheet": 0,
    "retention_days": 1,
    "reauth_ttl_seconds": 1,
    "auto_return_seconds": 1,
    "idle_timeout_seconds": 0,
    "display_callout_seconds": 1,
    "display_ready_keep_minutes": 0,
}


@router.put("/api/admin/settings")
def update_admin_settings(
    updates: Dict[str, Any],
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    sanitized: Dict[str, Any] = {}
    for k, v in updates.items():
        if k in _SETTING_MIN_INT:
            try:
                num = int(v)
            except (TypeError, ValueError):
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"{k} 값이 올바른 숫자가 아닙니다.")
            min_v = _SETTING_MIN_INT[k]
            if num < min_v:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"{k} 값은 {min_v} 이상이어야 합니다.")
            if k == "capture_shot_count" and num % 4 != 0:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="촬영 시도 횟수는 4컷 프레임에 맞춰 4의 배수(4, 8, 12...)여야 합니다.")
            sanitized[k] = num
        elif k in {"event_name", "club_name", "event_date"}:
            val = str(v or "").strip()
            if not val:
                label = "행사명" if k == "event_name" else ("동아리명" if k == "club_name" else "행사 날짜")
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"{label}은(는) 필수 입력 항목입니다.")
            sanitized[k] = val
        elif k == "share_contact_channels":
            if not isinstance(v, list):
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="소통 창구 목록 형식이 올바르지 않습니다.")
            sanitized[k] = sanitize_share_contact_channels(v)
        elif k == "share_contact_notice":
            sanitized[k] = str(v or "").strip()[:200]
        elif k == "admin_notify_emails":
            if not isinstance(v, list):
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="관리자 알림 이메일 목록 형식이 올바르지 않습니다.")
            cleaned_emails: List[str] = []
            for raw_em in v[:2]:
                em = str(raw_em or "").strip()
                if not em:
                    continue
                if "@" not in em or "." not in em.split("@", 1)[-1]:
                    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"올바르지 않은 이메일 형식입니다: {em}")
                cleaned_emails.append(em[:160])
            if not cleaned_emails:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="관리자 알림 이메일은 최소 1개 이상 입력해야 합니다.")
            sanitized[k] = cleaned_emails
        elif k in {"site_tab_title", "brand_en_name"}:
            val = str(v or "").strip()
            if not val:
                label = "브라우저 탭 제목" if k == "site_tab_title" else "상단 영문 브랜드명"
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"{label}은(는) 필수 입력 항목입니다.")
            sanitized[k] = val[:100]
        elif k == "brand_ko_title":
            sanitized[k] = str(v or "").strip()[:100]
        elif k in {"inquiry_admin_email_subject", "inquiry_reply_email_subject"}:
            val = str(v or "").strip()
            sanitized[k] = (val or str(DEFAULT_SYSTEM_SETTINGS[k]))[:200]
        elif k in {"inquiry_admin_email_body", "inquiry_reply_email_body"}:
            val = str(v or "").strip()
            sanitized[k] = (val or str(DEFAULT_SYSTEM_SETTINGS[k]))[:4000]
        else:
            sanitized[k] = v

    merged = set_settings(db, sanitized)
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="settings_updated", detail={"keys": list(sanitized.keys())})
    db.commit()
    return merged


@router.post("/api/admin/settings/reset")
def reset_admin_settings(
    auth: Tuple[Admin, AdminSession] = Depends(require_reauth),
    db: Session = Depends(get_db),
):
    admin, sess = auth
    sess.reauth_until = None
    current_token = get_setting(db, "display_device_token", DEFAULT_SYSTEM_SETTINGS["display_device_token"])
    defaults = dict(DEFAULT_SYSTEM_SETTINGS)
    defaults["display_device_token"] = current_token
    merged = set_settings(db, defaults)
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="settings_reset_to_defaults")
    db.commit()
    return merged


@router.get("/api/admin/stats")
def get_operation_stats(
    include_test: bool = Query(default=False),
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    inv = get_inventory_summary(db)
    cost_per_sheet = int(get_setting(db, "cost_per_sheet", 350))

    t_q = db.query(func.count(Ticket.id))
    if not include_test:
        t_q = t_q.filter(Ticket.is_test.is_(False))
    issued = t_q.scalar() or 0

    u_q = db.query(func.count(Ticket.id)).filter(Ticket.status == "used")
    if not include_test:
        u_q = u_q.filter(Ticket.is_test.is_(False))
    used = u_q.scalar() or 0

    rt_q = db.query(func.count(CaptureSession.id)).join(Ticket, CaptureSession.ticket_id == Ticket.id).filter(CaptureSession.retake_count > 0)
    if not include_test:
        rt_q = rt_q.filter(Ticket.is_test.is_(False))
    retakes = rt_q.scalar() or 0

    po_req_q = db.query(func.coalesce(func.sum(PrintOrder.requested_copies), 0))
    po_conf_q = db.query(func.coalesce(func.sum(PrintOrder.confirmed_copies), 0))
    if not include_test:
        po_req_q = po_req_q.filter(PrintOrder.is_test.is_(False))
        po_conf_q = po_conf_q.filter(PrintOrder.is_test.is_(False))
    req_copies = po_req_q.scalar() or 0
    conf_copies = po_conf_q.scalar() or 0

    cl_q = db.query(func.count(ClaimRecord.id)).join(Ticket, ClaimRecord.ticket_id == Ticket.id).filter(ClaimRecord.status == "claimed")
    if not include_test:
        cl_q = cl_q.filter(Ticket.is_test.is_(False))
    claimed = cl_q.scalar() or 0

    fr_q = (
        db.query(Frame.name, func.count(CaptureSession.id))
        .join(CaptureSession, CaptureSession.frame_id == Frame.id)
        .join(Ticket, CaptureSession.ticket_id == Ticket.id)
        .filter(Ticket.capture_status == "completed")
    )
    if not include_test:
        fr_q = fr_q.filter(Ticket.is_test.is_(False))
    frame_rows = fr_q.group_by(Frame.id).all()

    return {
        "issued_tickets": issued,
        "used_tickets": used,
        "retake_count": retakes,
        "requested_copies": int(req_copies),
        "confirmed_copies": int(conf_copies),
        "defective_used": inv["defective_used"],
        "test_used": inv["test_used"],
        "claimed_count": claimed,
        "unclaimed_count": max(0, used - claimed),
        "cost_per_sheet": cost_per_sheet,
        "estimated_cost": int(req_copies) * cost_per_sheet,
        "actual_cost": (inv["actual_used"] + inv["defective_used"]) * cost_per_sheet,
        "frame_breakdown": [{"frame_name": name, "count": cnt} for name, cnt in frame_rows],
    }


@router.get("/api/admin/stats/report")
def get_detailed_stats_report(
    include_test: bool = Query(default=False),
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    base = get_operation_stats(include_test=include_test, _auth=auth, db=db)

    try:
        kst = ZoneInfo("Asia/Seoul")
    except Exception:
        kst = timezone(timedelta(hours=9), name="KST")

    # Frame breakdown with sheets
    fr_q = (
        db.query(
            Frame.name,
            func.count(CaptureSession.id),
            func.coalesce(func.sum(PrintOrder.requested_copies), 0),
        )
        .join(CaptureSession, CaptureSession.frame_id == Frame.id)
        .join(Ticket, CaptureSession.ticket_id == Ticket.id)
        .outerjoin(PrintOrder, PrintOrder.ticket_id == Ticket.id)
        .filter(Ticket.capture_status == "completed")
    )
    if not include_test:
        fr_q = fr_q.filter(Ticket.is_test.is_(False))
    frame_rows = fr_q.group_by(Frame.id).order_by(func.count(CaptureSession.id).desc()).all()
    completed_count = sum(int(r[1]) for r in frame_rows)
    total_frame_uses = completed_count or 1
    frames_detailed = [
        {
            "frame_name": name,
            "count": int(cnt),
            "percentage": round((int(cnt) / total_frame_uses) * 100, 1),
            "sheets": int(sheets or 0),
        }
        for name, cnt, sheets in frame_rows
    ]

    # Hourly trend (KST)
    sess_q = db.query(CaptureSession, Ticket).join(Ticket, CaptureSession.ticket_id == Ticket.id).filter(Ticket.capture_status == "completed")
    if not include_test:
        sess_q = sess_q.filter(Ticket.is_test.is_(False))
    hourly_map: Dict[int, Dict[str, int]] = {}
    for cs, t in sess_q.all():
        dt = cs.updated_at or cs.created_at
        if dt:
            dt_kst = (dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt).astimezone(kst)
            h = dt_kst.hour
            bucket = hourly_map.setdefault(h, {"captures": 0, "sheets": 0})
            bucket["captures"] += 1
            if t.print_order:
                bucket["sheets"] += int(t.print_order.requested_copies or 0)
    hourly = [
        {"hour": f"{h:02d}시", "captures": hourly_map[h]["captures"], "sheets": hourly_map[h]["sheets"]}
        for h in sorted(hourly_map.keys())
    ]

    # /share lookup & download stats from AuditLog
    import json as _json

    lookup_logs = db.query(AuditLog).filter(AuditLog.action == "share_lookup").order_by(AuditLog.id.desc()).all()
    lookup_matched = 0
    recent_lookups = []
    for lg in lookup_logs:
        try:
            d = _json.loads(lg.detail_json or "{}")
            matched_cnt = int(d.get("matched_count", 0))
            if matched_cnt > 0:
                lookup_matched += 1
            if len(recent_lookups) < 200:
                recent_lookups.append(
                    {
                        "student_id": lg.actor_id or "-",
                        "name": d.get("input_name") or "-",
                        "phone": d.get("input_phone") or "-",
                        "matched_count": matched_cnt,
                        "ip": d.get("ip") or lg.ip_address or "-",
                        "internal_ip": d.get("internal_ip") or "-",
                        "forwarded_for": d.get("forwarded_for") or "-",
                        "client_uuid": d.get("client_uuid") or "-",
                        "created_at": iso_utc(lg.created_at),
                    }
                )
        except Exception:
            pass
    dl_logs = db.query(AuditLog).filter(AuditLog.action == "share_download").order_by(AuditLog.id.desc()).all()
    recent_downloads = []
    for lg in dl_logs[:20]:
        try:
            d = _json.loads(lg.detail_json or "{}")
        except Exception:
            d = {}
        recent_downloads.append(
            {
                "management_no": lg.target_id or "-",
                "ip": d.get("ip") or lg.ip_address or "-",
                "internal_ip": d.get("internal_ip") or "-",
                "forwarded_for": d.get("forwarded_for") or "-",
                "client_uuid": d.get("client_uuid") or "-",
                "created_at": iso_utc(lg.created_at),
            }
        )

    error_count = db.query(func.count(ErrorLog.id)).scalar() or 0

    inq_rows = db.query(Inquiry).order_by(Inquiry.updated_at.desc(), Inquiry.id.desc()).all()
    inq_pending = sum(1 for r in inq_rows if r.status == "pending")
    inq_answered = sum(1 for r in inq_rows if r.status == "answered")
    inq_closed = sum(1 for r in inq_rows if r.status == "closed")
    recent_inquiries = [
        {
            "id": r.id,
            "inquiry_no": r.inquiry_no,
            "category": r.category,
            "name": r.name,
            "student_id": r.student_id,
            "title": r.title,
            "status": r.status,
            "created_at": iso_utc(r.created_at),
            "updated_at": iso_utc(r.updated_at),
        }
        for r in inq_rows[:30]
    ]

    return {
        "summary": base,
        "completed_captures": completed_count,
        "frames": frames_detailed,
        "hourly": hourly,
        "share": {
            "lookup_count": len(lookup_logs),
            "lookup_matched_count": lookup_matched,
            "download_count": len(dl_logs),
            "recent_downloads": recent_downloads,
            "recent_lookups": recent_lookups,
        },
        "devices": {
            "kiosks": get_connected_devices("kiosk"),
            "displays": get_connected_devices("display"),
        },
        "inquiries": {
            "total_count": len(inq_rows),
            "pending_count": inq_pending,
            "answered_count": inq_answered,
            "closed_count": inq_closed,
            "recent": recent_inquiries,
        },
        "error_count": int(error_count),
    }


@router.get("/api/admin/export")
def export_data(
    fmt: str = Query(default="xlsx", pattern="^(xlsx|csv)$"),
    include_pii: bool = Query(default=False),
    include_test: bool = Query(default=False),
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, sess = auth
    if include_pii:
        if admin.role != "super_admin" or not sess.reauth_until or sess.reauth_until.replace(tzinfo=timezone.utc) <= datetime.now(timezone.utc):
            raise HTTPException(status_code=status.HTTP_428_PRECONDITION_REQUIRED, detail="개인정보 포함 내보내기는 총괄 관리자 재인증이 필요합니다.")
        sess.reauth_until = None
        db.commit()

    try:
        kst = ZoneInfo("Asia/Seoul")
    except Exception:
        kst = timezone(timedelta(hours=9), name="KST")

    headers = ["관리번호", "대기번호", "티켓상태", "배부상태", "촬영상태", "프레임", "신청매수", "인화완료매수", "수령상태", "사용시각 (KST, Asia/Seoul)"]
    if include_pii:
        headers.extend(["수령인이름", "학번", "전화번호"])

    def _build_rows(is_test_flag: bool) -> List[List[Any]]:
        ticket_list = (
            db.query(Ticket)
            .options(joinedload(Ticket.recipient), joinedload(Ticket.print_order), joinedload(Ticket.claim_record), joinedload(Ticket.capture_session).joinedload(CaptureSession.frame))
            .filter(Ticket.is_test.is_(is_test_flag))
            .order_by(asc(Ticket.id))
            .all()
        )
        out_rows = []
        for t in ticket_list:
            used_kst = "-"
            if t.used_at:
                dt = t.used_at.replace(tzinfo=timezone.utc) if t.used_at.tzinfo is None else t.used_at
                used_kst = dt.astimezone(kst).strftime("%Y-%m-%d %H:%M:%S")
            r = [
                t.management_no,
                t.display_queue_no or "-",
                t.status,
                t.distribution_status,
                t.capture_status,
                t.capture_session.frame.name if t.capture_session and t.capture_session.frame else "-",
                t.print_order.requested_copies if t.print_order else 0,
                t.print_order.confirmed_copies if t.print_order else 0,
                t.claim_record.status if t.claim_record else "unclaimed",
                used_kst,
            ]
            if include_pii:
                rec = t.recipient
                if rec and not rec.pii_deleted_at:
                    r.extend([rec.name, rec.student_id, rec.phone])
                else:
                    r.extend(["-", "-", "-"])
            out_rows.append(r)
        return out_rows

    event_rows = _build_rows(False)
    test_rows = _build_rows(True) if include_test else []

    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="data_exported", detail={"fmt": fmt, "include_pii": include_pii, "include_test": include_test, "count": len(event_rows) + len(test_rows)})
    db.commit()

    if fmt == "csv":
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(headers)
        writer.writerows(event_rows + test_rows)
        data = ("\ufeff" + buf.getvalue()).encode("utf-8")
        return Response(
            content=data,
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="codeon-photobooth-export.csv"', "Cache-Control": "no-store"},
        )

    wb = Workbook()
    ws = wb.active
    ws.title = "행사 티켓"
    ws.append(headers)
    for r in event_rows:
        ws.append(r)
    if include_test:
        ws_test = wb.create_sheet(title="테스트 티켓")
        ws_test.append(headers)
        for r in test_rows:
            ws_test.append(r)
    out = io.BytesIO()
    wb.save(out)
    out.seek(0)
    return Response(
        content=out.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="codeon-photobooth-export.xlsx"', "Cache-Control": "no-store"},
    )


@router.get("/api/admin/equipment-check")
def equipment_check(
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    settings = get_settings()
    storage = settings.storage_path
    usage = shutil.disk_usage(storage)
    free_gb = round(usage.free / (1024**3), 2)

    frames = db.query(Frame).filter(Frame.is_active.is_(True)).all()
    frames_ok = all(safe_join(storage / "frames", f.bg_filename).exists() for f in frames) if frames else False

    now = datetime.now(timezone.utc)
    agents = db.query(PrintAgent).filter(PrintAgent.is_active.is_(True)).all()
    agent_online = any(
        (a.last_seen_at.replace(tzinfo=timezone.utc) if a.last_seen_at and a.last_seen_at.tzinfo is None else a.last_seen_at)
        and (now - (a.last_seen_at.replace(tzinfo=timezone.utc) if a.last_seen_at.tzinfo is None else a.last_seen_at)) <= timedelta(seconds=20)
        for a in agents
    )

    inv = get_inventory_summary(db)
    reconcile_system_health(db, force=True)
    unresolved_errors = db.query(func.count(ErrorLog.id)).filter(ErrorLog.resolved.is_(False)).scalar() or 0
    unresolved_items = (
        db.query(ErrorLog)
        .filter(ErrorLog.resolved.is_(False))
        .order_by(desc(ErrorLog.id))
        .limit(50)
        .all()
    )

    return {
        "database_ok": True,
        "storage_free_gb": free_gb,
        "storage_ok": free_gb >= 1.0,
        "frames_count": len(frames),
        "frames_ok": frames_ok,
        "agent_online": agent_online,
        "printer_status": agents[0].printer_status if agents and agent_online else "unknown",
        "inventory_available": inv["available_for_new"],
        "unresolved_errors": unresolved_errors,
        "checked_at": now.isoformat(),
    }


@router.get("/api/admin/logs/audit")
def get_audit_logs(
    limit: int = Query(default=100, ge=1, le=500),
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    rows = db.query(AuditLog).order_by(desc(AuditLog.id)).limit(limit).all()
    return [
        {
            "id": r.id,
            "actor_type": r.actor_type,
            "actor_id": r.actor_id,
            "action": r.action,
            "target_type": r.target_type,
            "target_id": r.target_id,
            "detail_json": r.detail_json,
            "created_at": iso_utc(r.created_at),
        }
        for r in rows
    ]


@router.get("/api/admin/logs/errors")
def get_error_logs(
    resolved: Optional[bool] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    reconcile_system_health(db)
    q = db.query(ErrorLog)
    if resolved is not None:
        q = q.filter(ErrorLog.resolved.is_(resolved))
    rows = q.order_by(desc(ErrorLog.id)).limit(limit).all()
    return [
        {
            "id": r.id,
            "source": r.source,
            "severity": r.severity,
            "code": r.code,
            "message": r.message,
            "ticket_id": r.ticket_id,
            "job_id": r.job_id,
            "resolved": r.resolved,
            "created_at": iso_utc(r.created_at),
        }
        for r in rows
    ]


@router.post("/api/admin/logs/errors/{error_id}/resolve")
def resolve_error_log(
    error_id: int,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    err = db.query(ErrorLog).filter(ErrorLog.id == error_id).first()
    if not err:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="오류 기록을 찾을 수 없습니다.")
    err.resolved = True
    err.resolved_by_id = admin.id
    err.resolved_at = datetime.now(timezone.utc)
    db.commit()
    return {"ok": True}


@router.post("/api/admin/logs/errors/clear-all")
def clear_all_error_logs(
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    deleted = db.query(ErrorLog).delete()
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="error_logs_cleared", detail={"deleted": deleted})
    db.commit()
    return {"ok": True, "deleted": deleted}


@router.post("/api/admin/logs/audit/clear-all")
def clear_all_audit_logs(
    auth: Tuple[Admin, AdminSession] = Depends(require_reauth),
    db: Session = Depends(get_db),
):
    admin, sess = auth
    sess.reauth_until = None
    deleted = db.query(AuditLog).delete()
    db.commit()
    return {"ok": True, "deleted": deleted}


@router.get("/api/admin/privacy/expired")
def list_expired_pii(
    _auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    now = datetime.now(timezone.utc)
    rows = (
        db.query(Recipient)
        .options(joinedload(Recipient.ticket))
        .filter(Recipient.pii_deleted_at.is_(None), Recipient.retention_until <= now)
        .all()
    )
    return [
        {
            "ticket_id": r.ticket_id,
            "management_no": r.ticket.management_no if r.ticket else "-",
            "name_masked": mask_name(r.name),
            "student_id_masked": mask_student_id(r.student_id),
            "phone_masked": mask_phone(r.phone),
            "retention_until": iso_utc(r.retention_until),
        }
        for r in rows
    ]


@router.post("/api/admin/privacy/purge")
def purge_expired_pii(
    include_photos: bool = True,
    auth: Tuple[Admin, AdminSession] = Depends(require_reauth),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    now = datetime.now(timezone.utc)
    storage = get_settings().storage_path
    rows = db.query(Recipient).filter(Recipient.pii_deleted_at.is_(None), Recipient.retention_until <= now).all()
    purged = 0
    for r in rows:
        r.name = "[삭제됨]"
        r.student_id = "[삭제됨]"
        r.phone = "[삭제됨]"
        r.pii_deleted_at = now
        if include_photos:
            cap_dir = safe_join(storage, f"captures/ticket_{r.ticket_id}")
            if cap_dir.exists():
                shutil.rmtree(cap_dir, ignore_errors=True)
            final_file = safe_join(storage, f"finals/ticket_{r.ticket_id}.jpg")
            if final_file.exists():
                final_file.unlink(missing_ok=True)
        purged += 1

    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="privacy_purged", detail={"count": purged, "include_photos": include_photos})
    db.commit()
    return {"ok": True, "purged_count": purged}


@router.post("/api/admin/backup/create")
def create_sqlite_backup(
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    settings = get_settings()
    if not settings.DATABASE_URL.startswith("sqlite:///"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="SQLite 백업만 지원합니다.")

    db_file = Path(settings.DATABASE_URL.replace("sqlite:///", "", 1)).resolve()
    ts = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    backup_file = settings.backup_path / f"photobooth_backup_{ts}.db"

    # Use SQLite online backup API (safe under WAL mode!)
    src_conn = sqlite3.connect(str(db_file))
    dst_conn = sqlite3.connect(str(backup_file))
    try:
        src_conn.backup(dst_conn)
    finally:
        dst_conn.close()
        src_conn.close()

    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="backup_created", detail={"filename": backup_file.name})
    db.commit()
    return {"ok": True, "filename": backup_file.name, "size_bytes": backup_file.stat().st_size}


@router.get("/api/admin/capture-sessions")
def list_active_capture_sessions(
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(CaptureSession)
        .options(joinedload(CaptureSession.ticket))
        .filter(CaptureSession.status.notin_(["completed", "expired", "aborted"]))
        .order_by(desc(CaptureSession.last_heartbeat_at))
        .all()
    )
    now = datetime.now(timezone.utc)
    return [
        {
            "session_id": cs.id,
            "ticket_id": cs.ticket_id,
            "management_no": cs.ticket.management_no if cs.ticket else "-",
            "status": cs.status,
            "retake_count": cs.retake_count,
            "last_heartbeat_at": iso_utc(cs.last_heartbeat_at),
            "expires_at": iso_utc(cs.expires_at),
            "is_expired": (cs.expires_at.replace(tzinfo=timezone.utc) if cs.expires_at.tzinfo is None else cs.expires_at) <= now,
        }
        for cs in rows
    ]


@router.post("/api/admin/capture-sessions/{session_id}/terminate")
def terminate_capture_session(
    session_id: int,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    with immediate_tx(db):
        cs = db.query(CaptureSession).filter(CaptureSession.id == session_id).first()
        if not cs:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="촬영 세션을 찾을 수 없습니다.")
        if cs.status in ("completed", "expired", "aborted"):
            return {"ok": True, "already_closed": True}
        cs.status = "aborted"
        ticket = db.query(Ticket).filter(Ticket.id == cs.ticket_id).first()
        if ticket and ticket.status == "normal":
            ticket.capture_status = "not_started"
            release_reservation(db, ticket.id, note=f"운영자({admin.username}) 방치 세션 종료 반환")
        log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="capture_session_terminated", target_id=str(cs.ticket_id))
    return {"ok": True}


@router.get("/api/admin/test-summary")
def get_test_summary(
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    from app.models import PrintJob, TicketBatch

    test_tickets = db.query(func.count(Ticket.id)).filter(Ticket.is_test.is_(True)).scalar() or 0
    pending_test_jobs = (
        db.query(func.count(PrintJob.id))
        .join(PrintOrder, PrintJob.order_id == PrintOrder.id)
        .filter((PrintOrder.is_test.is_(True)) | (PrintOrder.is_mock.is_(True)), PrintJob.status.in_(["queued", "locked", "downloading", "printing", "needs_check"]))
        .scalar()
        or 0
    )
    sys_dummy_tickets = (
        db.query(func.count(Ticket.id))
        .join(TicketBatch, Ticket.batch_id == TicketBatch.id)
        .filter(TicketBatch.name == "__SYSTEM_TEST_PRINT__")
        .scalar()
        or 0
    )
    inv = get_inventory_summary(db)
    return {
        "test_tickets_count": int(test_tickets),
        "pending_test_or_mock_jobs": int(pending_test_jobs),
        "cleanable_count": int(test_tickets) + int(pending_test_jobs) + int(sys_dummy_tickets),
        "test_used_sheets_preserved": inv["test_used"],
    }


@router.post("/api/admin/test-cleanup")
def cleanup_pre_event_tests(
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Delete all test tickets, their captured/final photos, test batches, and cancel pending test/mock print jobs while preserving real event data & test_used inventory."""
    from app.models import TicketBatch

    admin, _ = auth
    storage = get_settings().storage_path
    test_tids: List[int] = []
    with immediate_tx(db):
        test_orders = db.query(PrintOrder).filter((PrintOrder.is_test.is_(True)) | (PrintOrder.is_mock.is_(True))).all()
        cleaned_count = 0
        for o in test_orders:
            for j in o.jobs:
                if j.status in ("queued", "needs_check", "printing", "locked"):
                    j.status = "cancelled"
                    cleaned_count += 1
            if o.status in ("queued", "preparing", "needs_check", "printing"):
                o.status = "cancelled"

        test_tickets = db.query(Ticket).filter(Ticket.is_test.is_(True)).all()
        for tt in test_tickets:
            test_tids.append(tt.id)
            release_reservation(db, tt.id, note="행사 시작 전 테스트 일괄 정리")
            db.delete(tt)
            cleaned_count += 1

        # Remove empty test batches and __SYSTEM_TEST_PRINT__ batches
        test_batches = db.query(TicketBatch).filter((TicketBatch.is_test.is_(True)) | (TicketBatch.name == "__SYSTEM_TEST_PRINT__")).all()
        for tb in test_batches:
            remaining = db.query(Ticket.id).filter(Ticket.batch_id == tb.id).count()
            if remaining == 0:
                db.delete(tb)

        if db.query(PrintOrder).filter(PrintOrder.status.in_(["failed", "needs_check"])).count() == 0:
            resolve_errors(db, source="print")
        log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="pre_event_test_cleanup", detail={"cleaned": cleaned_count, "deleted_tickets": len(test_tids)})

    # Remove captured & final photo files for deleted test tickets
    for tid in test_tids:
        cap_dir = storage / "captures" / f"ticket_{tid}"
        if cap_dir.exists():
            shutil.rmtree(cap_dir, ignore_errors=True)
        final_file = storage / "finals" / f"ticket_{tid}.jpg"
        if final_file.exists():
            final_file.unlink(missing_ok=True)

    return {"ok": True, "cancelled_jobs": cleaned_count, "deleted_tickets": len(test_tids)}


class SystemResetRequest(BaseModel):
    reset_all: bool = False
    tickets: bool = False
    print_queue: bool = False
    inventory: bool = False
    logs: bool = False
    frames: bool = False
    settings: bool = False


class KeepCodeTicketResetRequest(BaseModel):
    batch_id: Optional[int] = None


@router.post("/api/admin/system/reset-tickets-keep-codes")
def reset_tickets_keep_codes(
    payload: KeepCodeTicketResetRequest,
    auth: Tuple[Admin, AdminSession] = Depends(require_reauth),
    db: Session = Depends(get_db),
):
    from app.api.tickets import reset_ticket_internal_data

    admin, _ = auth
    storage = get_settings().storage_path

    q = db.query(Ticket).join(TicketBatch, Ticket.batch_id == TicketBatch.id).filter(
        TicketBatch.name != "__SYSTEM_TEST_PRINT__"
    )
    if payload.batch_id is not None:
        q = q.filter(Ticket.batch_id == payload.batch_id)

    set_db_resetting(True)
    reset_count = 0
    try:
        with immediate_tx(db):
            tickets = q.all()
            for t in tickets:
                reset_ticket_internal_data(db, t, storage)
                reset_count += 1
            log_audit(
                db,
                actor_type=admin.role,
                actor_id=str(admin.id),
                action="tickets_keep_codes_reset",
                detail={"batch_id": payload.batch_id, "reset_count": reset_count},
            )
    finally:
        set_db_resetting(False)

    return {"ok": True, "reset_count": reset_count}


@router.post("/api/admin/system/reset")
def system_database_reset(
    payload: SystemResetRequest,
    auth: Tuple[Admin, AdminSession] = Depends(require_reauth),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    do_tickets = payload.reset_all or payload.tickets
    do_print_queue = payload.reset_all or payload.print_queue or do_tickets
    do_inventory = payload.reset_all or payload.inventory
    do_logs = payload.reset_all or payload.logs
    do_frames = payload.reset_all or payload.frames
    do_settings = payload.reset_all or payload.settings

    if not any([do_tickets, do_print_queue, do_inventory, do_logs, do_frames, do_settings]):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="초기화할 항목을 하나 이상 선택해주세요.")

    storage = get_settings().storage_path
    set_db_resetting(True)
    try:
        with immediate_tx(db):
            if do_print_queue:
                db.query(ErrorLog).update({ErrorLog.job_id: None}, synchronize_session=False)
                db.query(PrintJobEvent).delete()
                db.query(PrintJobUnit).delete()
                db.query(PrintJob).delete()
                db.query(ClaimRecord).delete()
                db.query(PrintOrder).delete()
                db.query(PrintAgent).delete()

            if do_tickets:
                db.query(ErrorLog).update({ErrorLog.ticket_id: None, ErrorLog.job_id: None}, synchronize_session=False)
                db.query(InventoryTransaction).update({InventoryTransaction.ticket_id: None}, synchronize_session=False)
                db.query(FinalPhoto).delete()
                db.query(CapturedPhoto).delete()
                db.query(CaptureSession).delete()
                db.query(Recipient).delete()
                db.query(AdminNote).delete()
                db.query(ContactRecord).delete()
                db.query(InventoryReservation).delete()
                db.query(TicketReissue).delete()
                db.query(Ticket).delete()
                db.query(TicketBatch).delete()
                db.query(RetiredIdentifier).delete()

            if do_inventory:
                db.query(InventoryReservation).delete()
                db.query(InventoryTransaction).delete()
                inv = db.query(PrintInventory).filter(PrintInventory.id == 1).first()
                if inv:
                    inv.initial_quantity = 200
                    inv.added_quantity = 0
                    inv.emergency_reserve = 10
                    inv.actual_used = 0
                    inv.test_used = 0
                    inv.defective_used = 0
                    inv.low_warning_threshold = 50
                    inv.critical_warning_threshold = 20
                    inv.cartridge_replacements = 0
                    inv.cartridge_capacity = 54
                    inv.cartridge_used_since_replace = 0

            if do_frames:
                db.query(CaptureSession).update({CaptureSession.frame_id: None}, synchronize_session=False)
                db.query(FinalPhoto).update({FinalPhoto.frame_id: None}, synchronize_session=False)
                db.query(Frame).delete()

            if do_settings:
                db.query(SystemSetting).delete()

            if do_logs:
                db.query(ErrorLog).delete()
                db.query(AuditLog).delete()

            db.flush()

            try:
                seq_tables: List[str] = []
                if do_print_queue:
                    seq_tables.extend(["print_orders", "print_jobs", "print_job_units", "print_job_events", "claim_records", "print_agents"])
                if do_tickets:
                    seq_tables.extend([
                        "ticket_batches",
                        "tickets",
                        "capture_sessions",
                        "captured_photos",
                        "final_photos",
                        "recipients",
                        "admin_notes",
                        "contact_records",
                        "ticket_reissues",
                    ])
                if do_frames:
                    seq_tables.append("frames")
                if do_logs:
                    seq_tables.extend(["error_logs", "audit_logs"])
                if seq_tables:
                    placeholders = ", ".join(f"'{t}'" for t in seq_tables)
                    db.execute(text(f"DELETE FROM sqlite_sequence WHERE name IN ({placeholders})"))
            except Exception:
                pass

        # File cleanup outside DB lock
        if do_tickets:
            for sub in ("captures", "finals"):
                target_dir = storage / sub
                if target_dir.exists():
                    shutil.rmtree(target_dir, ignore_errors=True)
                target_dir.mkdir(parents=True, exist_ok=True)

        if do_frames:
            frames_dir = storage / "frames"
            if frames_dir.exists():
                shutil.rmtree(frames_dir, ignore_errors=True)
            frames_dir.mkdir(parents=True, exist_ok=True)

        # Re-seed bootstrap defaults (default frame, default settings, inventory row)
        ensure_bootstrap_data(db)
        log_audit(
            db,
            actor_type=admin.role,
            actor_id=str(admin.id),
            action="system_database_reset",
            detail={
                "reset_all": payload.reset_all,
                "tickets": do_tickets,
                "print_queue": do_print_queue,
                "inventory": do_inventory,
                "logs": do_logs,
                "frames": do_frames,
                "settings": do_settings,
            },
        )
        db.commit()
    finally:
        set_db_resetting(False)

    return {"ok": True}

