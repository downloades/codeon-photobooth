from __future__ import annotations

import math
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import asc, desc, func, or_
from sqlalchemy.orm import Session, joinedload

from app.core.config import get_settings
from app.services.settings_service import get_setting, set_settings
from app.core.database import get_db, immediate_tx
from app.core.deps import get_current_admin, require_reauth, require_super_admin
from app.core.security import (
    generate_capture_code,
    generate_secure_token,
    iso_utc,
    mask_name,
    mask_phone,
    mask_student_id,
    safe_join,
)
from app.models import (
    Admin,
    AdminNote,
    AdminSession,
    CapturedPhoto,
    CaptureSession,
    ClaimRecord,
    ContactRecord,
    ErrorLog,
    FinalPhoto,
    InventoryReservation,
    PrintJob,
    PrintJobEvent,
    PrintJobUnit,
    PrintOrder,
    Recipient,
    RetiredIdentifier,
    Ticket,
    TicketBatch,
    TicketPrintConfig,
    TicketReissue,
)
from app.services.audit_service import log_audit
from app.services.inventory_service import release_reservation
from app.services.pdf_service import generate_alignment_test_pdf, generate_tickets_pdf

router = APIRouter(prefix="/api/admin/tickets", tags=["admin-tickets"])


class CreateBatchRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    quantity: int = Field(..., ge=1, le=1000)
    is_test: bool = False
    memo: Optional[str] = Field(default=None, max_length=500)


class VoidTicketRequest(BaseModel):
    reason: str = Field(..., min_length=1, max_length=255)


class ReissueTicketRequest(BaseModel):
    reason: str = Field(..., min_length=1, max_length=255)


class DeleteTicketRequest(BaseModel):
    confirm_management_no: str = Field(..., min_length=3, max_length=32)


class PrintConfigUpdateRequest(BaseModel):
    duplex_mode: str = Field(..., pattern="^(long_edge|short_edge)$")
    front_offset_x_mm: float = Field(default=0.0, ge=-30.0, le=30.0)
    front_offset_y_mm: float = Field(default=0.0, ge=-30.0, le=30.0)
    back_offset_x_mm: float = Field(default=0.0, ge=-30.0, le=30.0)
    back_offset_y_mm: float = Field(default=0.0, ge=-30.0, le=30.0)
    margin_top_mm: float = Field(default=8.0, ge=0.0, le=40.0)
    margin_bottom_mm: float = Field(default=8.0, ge=0.0, le=40.0)
    margin_left_mm: float = Field(default=8.0, ge=0.0, le=40.0)
    margin_right_mm: float = Field(default=8.0, ge=0.0, le=40.0)
    cut_gap_mm: float = Field(default=4.0, ge=0.0, le=20.0)
    show_cut_lines: bool = True


class PdfRequest(BaseModel):
    scope: str = Field(default="batch", pattern="^(all|batch|selected|undistributed|test|reissued)$")
    batch_id: Optional[int] = None
    ticket_ids: List[int] = Field(default_factory=list)
    layout_type: str = Field(default="4", pattern="^(4|6|10)$")
    mode: str = Field(default="duplex", pattern="^(duplex|front_only|back_only)$")
    header_color: bool = True


class BulkActionRequest(BaseModel):
    ticket_ids: List[int] = Field(..., min_length=1, max_length=1000)
    action: str = Field(..., pattern="^(distribute|undistribute|claim|add_note|delete)$")
    note: Optional[str] = Field(default=None, max_length=500)


def _next_management_seq(db: Session) -> int:
    rows = db.query(Ticket.management_no).all()
    best = 0
    for (val,) in rows:
        if val and val.startswith("TK-"):
            try:
                best = max(best, int(val.split("-", 1)[1]))
            except ValueError:
                pass
    return best + 1


def _unique_identifiers(db: Session, count: int) -> List[Tuple[str, str, str]]:
    existing_qr = {r[0] for r in db.query(Ticket.qr_token).all()} | {
        r[0] for r in db.query(RetiredIdentifier.value).filter(RetiredIdentifier.kind == "qr_token").all()
    }
    existing_code = {r[0] for r in db.query(Ticket.capture_code).all()} | {
        r[0] for r in db.query(RetiredIdentifier.value).filter(RetiredIdentifier.kind == "capture_code").all()
    }
    seq = _next_management_seq(db)
    results: List[Tuple[str, str, str]] = []
    for _ in range(count):
        while True:
            qr = generate_secure_token(24)
            if qr not in existing_qr:
                existing_qr.add(qr)
                break
        while True:
            code = generate_capture_code()
            if code not in existing_code:
                existing_code.add(code)
                break
        mgmt = f"TK-{seq:04d}"
        seq += 1
        results.append((qr, code, mgmt))
    return results


@router.get("/batches")
def list_batches(
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    batches = (
        db.query(TicketBatch)
        .filter(TicketBatch.name != "__SYSTEM_TEST_PRINT__")
        .order_by(TicketBatch.id.desc())
        .all()
    )
    counts = dict(
        db.query(Ticket.batch_id, func.count(Ticket.id))
        .group_by(Ticket.batch_id)
        .all()
    )
    return [
        {
            "id": b.id,
            "name": b.name,
            "quantity": int(counts.get(b.id, 0)),
            "issued_quantity": b.quantity,
            "is_test": b.is_test,
            "memo": b.memo,
            "created_at": iso_utc(b.created_at),
        }
        for b in batches
        if int(counts.get(b.id, 0)) > 0
    ]


@router.post("/batches")
def create_batch(
    payload: CreateBatchRequest,
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    with immediate_tx(db):
        batch = TicketBatch(
            name=payload.name.strip(),
            quantity=payload.quantity,
            is_test=payload.is_test,
            memo=payload.memo,
            created_by_id=admin.id,
        )
        db.add(batch)
        db.flush()

        pairs = _unique_identifiers(db, payload.quantity)
        for qr, code, mgmt in pairs:
            db.add(
                Ticket(
                    batch_id=batch.id,
                    qr_token=qr,
                    capture_code=code,
                    management_no=mgmt,
                    is_test=payload.is_test,
                )
            )
        log_audit(
            db,
            actor_type=admin.role,
            actor_id=str(admin.id),
            action="ticket_batch_issued",
            target_type="ticket_batch",
            target_id=str(batch.id),
            detail={"quantity": payload.quantity, "is_test": payload.is_test},
        )
    return {"id": batch.id, "name": batch.name, "quantity": batch.quantity, "is_test": batch.is_test}


def _serialize_ticket_row(
    t: Ticket,
    notes_count: int = 0,
    has_error: bool = False,
    has_important_note: bool = False,
) -> Dict[str, Any]:
    rec = t.recipient
    po = t.print_order
    cr = t.claim_record
    cs = t.capture_session
    return {
        "id": t.id,
        "batch_id": t.batch_id,
        "batch_name": t.batch.name if t.batch else None,
        "capture_code": t.capture_code,
        "management_no": t.management_no,
        "queue_number": t.queue_number,
        "display_queue_no": t.display_queue_no,
        "status": t.status,
        "distribution_status": t.distribution_status,
        "capture_status": t.capture_status,
        "is_test": t.is_test,
        "is_claim_only": t.is_claim_only,
        "is_important": t.is_important,
        "is_lost": t.is_lost,
        "contact_status": t.contact_status,
        "retake_count": cs.retake_count if cs else 0,
        "frame_id": cs.frame_id if cs else None,
        "frame_name": cs.frame.name if cs and cs.frame else None,
        "has_final_photo": t.final_photo is not None,
        "recipient_masked": {
            "name": mask_name(rec.name) if rec and not rec.pii_deleted_at else None,
            "student_id": mask_student_id(rec.student_id) if rec and not rec.pii_deleted_at else None,
            "phone": mask_phone(rec.phone) if rec and not rec.pii_deleted_at else None,
            "pii_deleted": bool(rec.pii_deleted_at) if rec else False,
            "retention_until": iso_utc(rec.retention_until) if rec and not rec.pii_deleted_at else None,
        }
        if rec
        else None,
        "print_order": {
            "id": po.id,
            "requested_copies": po.requested_copies,
            "confirmed_copies": po.confirmed_copies,
            "failed_copies": po.failed_copies,
            "status": po.status,
            "is_mock": po.is_mock,
        }
        if po
        else None,
        "claim": {
            "status": cr.status,
            "delivered_copies": cr.delivered_copies,
            "deliverable_copies": max(0, (po.confirmed_copies if po else 0) - cr.delivered_copies),
            "claimed_at": iso_utc(cr.claimed_at),
        }
        if cr
        else {
            "status": "unclaimed",
            "delivered_copies": 0,
            "deliverable_copies": po.confirmed_copies if po else 0,
            "claimed_at": None,
        },
        "notes_count": notes_count,
        "has_important_note": has_important_note,
        "has_error": has_error,
        "void_reason": t.void_reason,
        "created_at": iso_utc(t.created_at),
        "used_at": iso_utc(t.used_at),
    }


@router.get("")
def list_tickets(
    q: Optional[str] = Query(default=None, max_length=100),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    distribution_status: Optional[str] = Query(default=None),
    capture_status: Optional[str] = Query(default=None),
    print_status: Optional[str] = Query(default=None),
    claim_status: Optional[str] = Query(default=None),
    frame_id: Optional[int] = Query(default=None),
    is_retake: Optional[bool] = Query(default=None),
    is_important: Optional[bool] = Query(default=None),
    is_lost: Optional[bool] = Query(default=None),
    is_test: Optional[bool] = Query(default=None),
    has_note: Optional[bool] = Query(default=None),
    batch_id: Optional[int] = Query(default=None),
    sort: str = Query(default="management_no"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=2000, ge=1, le=2000),
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    query = (
        db.query(Ticket)
        .options(
            joinedload(Ticket.batch),
            joinedload(Ticket.recipient),
            joinedload(Ticket.print_order),
            joinedload(Ticket.claim_record),
            joinedload(Ticket.capture_session).joinedload(CaptureSession.frame),
            joinedload(Ticket.final_photo),
        )
    )

    if batch_id is not None:
        query = query.filter(Ticket.batch_id == batch_id)
    if status_filter:
        query = query.filter(Ticket.status == status_filter)
    if distribution_status:
        query = query.filter(Ticket.distribution_status == distribution_status)
    if capture_status:
        query = query.filter(Ticket.capture_status == capture_status)
    if is_important is not None:
        query = query.filter(Ticket.is_important.is_(is_important))
    if is_lost is not None:
        query = query.filter(Ticket.is_lost.is_(is_lost))
    if is_test is not None:
        query = query.filter(Ticket.is_test.is_(is_test))

    if print_status:
        query = query.join(PrintOrder, PrintOrder.ticket_id == Ticket.id).filter(PrintOrder.status == print_status)
    if claim_status:
        if claim_status == "unclaimed":
            query = query.outerjoin(ClaimRecord, ClaimRecord.ticket_id == Ticket.id).filter(
                or_(ClaimRecord.id.is_(None), ClaimRecord.status == "unclaimed")
            )
        else:
            query = query.join(ClaimRecord, ClaimRecord.ticket_id == Ticket.id).filter(ClaimRecord.status == claim_status)
    if frame_id is not None:
        query = query.join(CaptureSession, CaptureSession.ticket_id == Ticket.id).filter(CaptureSession.frame_id == frame_id)
    if is_retake is not None:
        query = query.join(CaptureSession, CaptureSession.ticket_id == Ticket.id).filter(
            CaptureSession.retake_count > 0 if is_retake else CaptureSession.retake_count == 0
        )
    if has_note is True:
        note_tids = db.query(AdminNote.ticket_id).distinct()
        query = query.filter(Ticket.id.in_(note_tids))

    if q and q.strip():
        term = q.strip()
        upper_term = term.upper()
        like = f"%{term}%"
        digits_only = re.sub(r"\D", "", term)
        conds = [
            Ticket.management_no.ilike(f"%{upper_term}%"),
            Ticket.capture_code.ilike(f"%{upper_term}%"),
            Ticket.display_queue_no.ilike(like),
        ]
        # Numeric suffix search for management_no (e.g. "128" -> TK-000128)
        if digits_only:
            conds.append(Ticket.management_no.ilike(f"%{digits_only.zfill(6)}%"))
            conds.append(Ticket.management_no.ilike(f"%{digits_only}%"))
            conds.append(Ticket.queue_number == int(digits_only))
        rec_tids = (
            db.query(Recipient.ticket_id)
            .filter(
                Recipient.pii_deleted_at.is_(None),
                or_(Recipient.name.ilike(like), Recipient.student_id.ilike(like), Recipient.phone.ilike(like)),
            )
        )
        conds.append(Ticket.id.in_(rec_tids))
        note_match_tids = db.query(AdminNote.ticket_id).filter(AdminNote.content.ilike(like))
        conds.append(Ticket.id.in_(note_match_tids))
        query = query.filter(or_(*conds))

    if sort == "oldest":
        query = query.order_by(asc(Ticket.id))
    elif sort == "management_no":
        query = query.order_by(asc(Ticket.management_no))
    elif sort == "queue_no":
        query = query.order_by(asc(Ticket.queue_number), asc(Ticket.id))
    else:
        query = query.order_by(desc(Ticket.id))

    total = query.count()
    items = query.offset((page - 1) * page_size).limit(page_size).all()

    tids = [t.id for t in items]
    note_counts = dict(
        db.query(AdminNote.ticket_id, func.count(AdminNote.id))
        .filter(AdminNote.ticket_id.in_(tids))
        .group_by(AdminNote.ticket_id)
        .all()
    ) if tids else {}
    important_note_tids = {
        r[0]
        for r in db.query(AdminNote.ticket_id)
        .filter(AdminNote.ticket_id.in_(tids), AdminNote.is_important.is_(True))
        .all()
    } if tids else set()
    err_tids = {
        r[0]
        for r in db.query(ErrorLog.ticket_id)
        .filter(ErrorLog.ticket_id.in_(tids), ErrorLog.resolved.is_(False))
        .all()
    } if tids else set()

    return {
        "total": total,
        "page": page,
        "page_size": page_size,
        "items": [
            _serialize_ticket_row(t, note_counts.get(t.id, 0), t.id in err_tids, t.id in important_note_tids)
            for t in items
        ],
    }


@router.get("/print-configs")
def get_print_configs(
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    cfgs = db.query(TicketPrintConfig).order_by(TicketPrintConfig.id.asc()).all()
    front_offsets = get_setting(db, "ticket_front_offsets", {}) or {}
    return [
        {
            "layout_type": c.layout_type,
            "duplex_mode": c.duplex_mode,
            "front_offset_x_mm": float((front_offsets.get(c.layout_type) or {}).get("x", 0.0)),
            "front_offset_y_mm": float((front_offsets.get(c.layout_type) or {}).get("y", 0.0)),
            "back_offset_x_mm": c.back_offset_x_mm,
            "back_offset_y_mm": c.back_offset_y_mm,
            "margin_top_mm": c.margin_top_mm,
            "margin_bottom_mm": c.margin_bottom_mm,
            "margin_left_mm": c.margin_left_mm,
            "margin_right_mm": c.margin_right_mm,
            "cut_gap_mm": c.cut_gap_mm,
            "show_cut_lines": c.show_cut_lines,
        }
        for c in cfgs
    ]


@router.put("/print-configs/{layout_type}")
def update_print_config(
    layout_type: str,
    payload: PrintConfigUpdateRequest,
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    if layout_type not in ("4", "6", "10"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="지원하지 않는 레이아웃입니다.")
    cfg = db.query(TicketPrintConfig).filter(TicketPrintConfig.layout_type == layout_type).first()
    if not cfg:
        cfg = TicketPrintConfig(layout_type=layout_type)
        db.add(cfg)
    data = payload.model_dump()
    front_x = data.pop("front_offset_x_mm", 0.0)
    front_y = data.pop("front_offset_y_mm", 0.0)
    for k, v in data.items():
        setattr(cfg, k, v)
    front_offsets = dict(get_setting(db, "ticket_front_offsets", {}) or {})
    front_offsets[layout_type] = {"x": float(front_x), "y": float(front_y)}
    set_settings(db, {"ticket_front_offsets": front_offsets})
    admin, _ = auth
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="ticket_print_config_updated", target_id=layout_type)
    db.commit()
    return {"ok": True}


def _resolve_pdf_tickets(db: Session, payload: PdfRequest) -> List[Ticket]:
    sys_batch_ids = [r[0] for r in db.query(TicketBatch.id).filter(TicketBatch.name == "__SYSTEM_TEST_PRINT__").all()]
    q = db.query(Ticket)
    if sys_batch_ids and payload.scope != "selected":
        q = q.filter(~Ticket.batch_id.in_(sys_batch_ids))
    if payload.scope == "batch":
        if not payload.batch_id:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="배치 ID를 선택해주세요.")
        q = q.filter(Ticket.batch_id == payload.batch_id)
    elif payload.scope == "selected":
        if not payload.ticket_ids:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="출력할 티켓을 선택해주세요.")
        q = q.filter(Ticket.id.in_(payload.ticket_ids))
    elif payload.scope == "undistributed":
        q = q.filter(Ticket.distribution_status == "undistributed", Ticket.status == "normal")
    elif payload.scope == "test":
        q = q.filter(Ticket.is_test.is_(True))
    elif payload.scope == "reissued":
        q = q.filter(Ticket.reissued_from_id.isnot(None))
    return q.order_by(Ticket.id.asc()).all()


@router.post("/pdf/preview")
def preview_pdf_info(
    payload: PdfRequest,
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    tickets = _resolve_pdf_tickets(db, payload)
    per_page = int(payload.layout_type)
    sheets = max(1, math.ceil(len(tickets) / per_page)) if tickets else 0
    pages = sheets * 2 if payload.mode == "duplex" else sheets
    void_count = sum(1 for t in tickets if t.status == "void")
    used_count = sum(1 for t in tickets if t.status == "used")
    return {
        "ticket_count": len(tickets),
        "void_count": void_count,
        "used_count": used_count,
        "layout_type": payload.layout_type,
        "mode": payload.mode,
        "sheet_count": sheets,
        "pdf_page_count": pages,
    }


@router.post("/pdf")
def download_tickets_pdf(
    payload: PdfRequest,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    tickets = _resolve_pdf_tickets(db, payload)
    if not tickets:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="출력할 티켓이 없습니다.")
    cfg = db.query(TicketPrintConfig).filter(TicketPrintConfig.layout_type == payload.layout_type).first()
    if not cfg:
        cfg = TicketPrintConfig(layout_type=payload.layout_type)

    front_offsets = get_setting(db, "ticket_front_offsets", {}) or {}
    fo = front_offsets.get(payload.layout_type) or {}
    pdf_bytes = generate_tickets_pdf(
        tickets,
        cfg,
        mode=payload.mode,
        front_offset_x_mm=float(fo.get("x", 0.0)),
        front_offset_y_mm=float(fo.get("y", 0.0)),
        header_color=payload.header_color,
    )
    admin, _ = auth
    log_audit(
        db,
        actor_type=admin.role,
        actor_id=str(admin.id),
        action="ticket_pdf_generated",
        detail={"scope": payload.scope, "count": len(tickets), "layout": payload.layout_type, "mode": payload.mode},
    )
    db.commit()

    fname = f"codeon-tickets-{payload.scope}-{payload.layout_type}up-{payload.mode}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{fname}"', "Cache-Control": "no-store"},
    )


@router.get("/pdf/alignment-test")
def download_alignment_test_pdf(
    layout_type: str = Query(default="4", pattern="^(4|6|10)$"),
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    cfg = db.query(TicketPrintConfig).filter(TicketPrintConfig.layout_type == layout_type).first()
    if not cfg:
        cfg = TicketPrintConfig(layout_type=layout_type)
    pdf_bytes = generate_alignment_test_pdf(cfg)
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="codeon-alignment-test-{layout_type}up.pdf"', "Cache-Control": "no-store"},
    )


@router.get("/{ticket_id}")
def get_ticket_detail(
    ticket_id: int,
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    t = (
        db.query(Ticket)
        .options(
            joinedload(Ticket.recipient),
            joinedload(Ticket.print_order).joinedload(PrintOrder.jobs),
            joinedload(Ticket.claim_record),
            joinedload(Ticket.capture_session).joinedload(CaptureSession.frame),
            joinedload(Ticket.final_photo),
        )
        .filter(Ticket.id == ticket_id)
        .first()
    )
    if not t:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="티켓을 찾을 수 없습니다.")
    notes = db.query(AdminNote).filter(AdminNote.ticket_id == t.id).order_by(AdminNote.id.desc()).all()
    contacts = db.query(ContactRecord).filter(ContactRecord.ticket_id == t.id).order_by(ContactRecord.id.desc()).all()
    data = _serialize_ticket_row(t, len(notes), has_important_note=any(n.is_important for n in notes))
    data["notes"] = [
        {"id": n.id, "content": n.content, "is_important": n.is_important, "created_at": iso_utc(n.created_at)}
        for n in notes
    ]
    data["contacts"] = [
        {"id": c.id, "contact_status": c.contact_status, "note": c.note, "created_at": iso_utc(c.created_at)}
        for c in contacts
    ]
    data["jobs"] = [
        {
            "id": j.id,
            "job_type": j.job_type,
            "copies_requested": j.copies_requested,
            "copies_sent_to_spooler": j.copies_sent_to_spooler,
            "copies_confirmed": j.copies_confirmed,
            "copies_failed": j.copies_failed,
            "status": j.status,
            "error_message": j.error_message,
            "created_at": iso_utc(j.created_at),
        }
        for j in (t.print_order.jobs if t.print_order else [])
    ]
    captured = (
        db.query(CapturedPhoto)
        .filter(CapturedPhoto.session_id == t.capture_session.id)
        .order_by(CapturedPhoto.attempt_no.asc(), CapturedPhoto.slot_index.asc())
        .all()
        if t.capture_session
        else []
    )
    data["captured_photos"] = [
        {
            "id": cp.id,
            "attempt_no": cp.attempt_no,
            "slot_index": cp.slot_index,
            "is_selected": cp.is_selected,
            "url": f"/api/admin/tickets/{t.id}/captured-photos/{cp.id}",
        }
        for cp in captured
    ]
    return data


@router.get("/{ticket_id}/pii")
def get_ticket_pii(
    ticket_id: int,
    request: Request,
    reason: str = Query(default="본인 확인 및 운영 문의"),
    auth: Tuple[Admin, AdminSession] = Depends(require_reauth),
    db: Session = Depends(get_db),
):
    admin, sess = auth
    rec = db.query(Recipient).filter(Recipient.ticket_id == ticket_id).first()
    if not rec or rec.pii_deleted_at:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="조회 가능한 개인정보가 없습니다.")
    sess.reauth_until = None
    log_audit(
        db,
        actor_type=admin.role,
        actor_id=str(admin.id),
        action="pii_viewed",
        target_type="ticket",
        target_id=str(ticket_id),
        detail={"reason": reason},
        ip_address=request.client.host if request.client else None,
    )
    db.commit()
    return {
        "name": rec.name,
        "student_id": rec.student_id,
        "phone": rec.phone,
        "consent_at": iso_utc(rec.consent_at),
        "consent_version": rec.consent_version,
        "retention_until": iso_utc(rec.retention_until),
    }


class AdminRecipientUpdateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=64)
    student_id: str = Field(..., min_length=1, max_length=32)
    phone: str = Field(..., min_length=4, max_length=32)


@router.put("/{ticket_id}/recipient")
def upsert_ticket_recipient(
    ticket_id: int,
    payload: AdminRecipientUpdateRequest,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    t = db.query(Ticket).filter(Ticket.id == ticket_id).first()
    if not t:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="티켓을 찾을 수 없습니다.")
    name = payload.name.strip()
    sid = payload.student_id.strip()
    phone = payload.phone.strip()
    if not name or not sid or len("".join(c for c in phone if c.isdigit())) < 4:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="이름, 학번, 전화번호를 정확히 입력하세요.")

    now = datetime.now(timezone.utc)
    retention_days = int(get_setting(db, "retention_days", 16))
    rec = db.query(Recipient).filter(Recipient.ticket_id == ticket_id).first()
    if rec:
        rec.name = name
        rec.student_id = sid
        rec.phone = phone
        rec.pii_deleted_at = None
        if not rec.retention_until or rec.retention_until < now:
            rec.retention_until = now + timedelta(days=retention_days)
    else:
        rec = Recipient(
            ticket_id=ticket_id,
            name=name,
            student_id=sid,
            phone=phone,
            consent_agreed=True,
            consent_version=str(get_setting(db, "consent_version", "2026.1")),
            consent_at=now,
            retention_until=now + timedelta(days=retention_days),
        )
        db.add(rec)
    log_audit(
        db,
        actor_type=admin.role,
        actor_id=str(admin.id),
        action="recipient_updated_by_admin",
        target_type="ticket",
        target_id=str(ticket_id),
        detail={"student_id": sid},
    )
    db.commit()
    return {"ok": True}


@router.get("/{ticket_id}/photo")
def get_ticket_photo(
    ticket_id: int,
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    fp = db.query(FinalPhoto).filter(FinalPhoto.ticket_id == ticket_id).first()
    if not fp:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="최종 사진이 없습니다.")
    path = safe_join(get_settings().storage_path, fp.file_path)
    if not path.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="사진 파일을 찾을 수 없습니다.")
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@router.get("/{ticket_id}/captured-photos/{photo_id}")
def get_ticket_captured_photo(
    ticket_id: int,
    photo_id: int,
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    cs = db.query(CaptureSession).filter(CaptureSession.ticket_id == ticket_id).first()
    cp = (
        db.query(CapturedPhoto)
        .filter(CapturedPhoto.id == photo_id, CapturedPhoto.session_id == cs.id)
        .first()
        if cs
        else None
    )
    if not cp or not cp.file_path:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="원본 컷 사진을 찾을 수 없습니다.")
    path = safe_join(get_settings().storage_path, cp.file_path)
    if not path.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="사진 파일을 찾을 수 없습니다.")
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@router.post("/{ticket_id}/distribute")
def mark_distributed(
    ticket_id: int,
    distributed: bool = True,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    t = db.query(Ticket).filter(Ticket.id == ticket_id).first()
    if not t:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="티켓을 찾을 수 없습니다.")
    t.distribution_status = "distributed" if distributed else "undistributed"
    t.distributed_at = datetime.now(timezone.utc) if distributed else None
    admin, _ = auth
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="ticket_distribute", target_id=str(t.id), detail={"distributed": distributed})
    db.commit()
    return {"ok": True, "distribution_status": t.distribution_status}


@router.post("/distribute-by-qr")
def distribute_by_qr(
    qr_token: str,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    token = qr_token.split("?t=", 1)[-1].split("&", 1)[0].strip()
    t = db.query(Ticket).filter(Ticket.qr_token == token).first()
    if not t:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="티켓을 찾을 수 없습니다.")
    t.distribution_status = "distributed"
    t.distributed_at = datetime.now(timezone.utc)
    admin, _ = auth
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="ticket_distribute_qr", target_id=str(t.id))
    db.commit()
    return {"ok": True, "management_no": t.management_no, "capture_code": t.capture_code}


@router.post("/{ticket_id}/void")
def void_ticket(
    ticket_id: int,
    payload: VoidTicketRequest,
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    with immediate_tx(db):
        t = db.query(Ticket).filter(Ticket.id == ticket_id).first()
        if not t:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="티켓을 찾을 수 없습니다.")
        if t.status == "void":
            return {"ok": True}
        t.status = "void"
        t.void_reason = payload.reason.strip()
        t.void_by_id = admin.id
        t.void_at = datetime.now(timezone.utc)
        if t.capture_status != "completed":
            release_reservation(db, t.id, note=f"티켓 무효 처리 반환: {t.void_reason}")
        log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="ticket_void", target_id=str(t.id), detail={"reason": t.void_reason})
    return {"ok": True}


@router.post("/{ticket_id}/reissue")
def reissue_ticket(
    ticket_id: int,
    payload: ReissueTicketRequest,
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    with immediate_tx(db):
        old = db.query(Ticket).filter(Ticket.id == ticket_id).first()
        if not old:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="기존 티켓을 찾을 수 없습니다.")
        if old.status == "void":
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="이미 무효화된 티켓입니다.")

        already_captured = old.capture_status == "completed" or old.status == "used"
        qr, code, mgmt = _unique_identifiers(db, 1)[0]

        new_t = Ticket(
            batch_id=old.batch_id,
            qr_token=qr,
            capture_code=code,
            management_no=mgmt,
            status="used" if already_captured else "normal",
            distribution_status="distributed",
            distributed_at=datetime.now(timezone.utc),
            capture_status=old.capture_status,
            is_test=old.is_test,
            is_claim_only=already_captured,
            reissued_from_id=old.id,
            queue_number=old.queue_number,
            display_queue_no=old.display_queue_no,
            used_at=old.used_at,
        )
        # Clear unique queue_number from old ticket before assigning to new_t
        if old.queue_number is not None:
            old_q = old.queue_number
            old.queue_number = None
            db.flush()
            new_t.queue_number = old_q

        old.status = "void"
        old.void_reason = f"재발급 ({payload.reason.strip()})"
        old.void_by_id = admin.id
        old.void_at = datetime.now(timezone.utc)
        if not already_captured:
            release_reservation(db, old.id, note="티켓 재발급 기존 예약 반환")
        db.add(new_t)
        db.flush()

        # Transfer recipient, final photo, print order, claim record if present
        if old.recipient:
            old.recipient.ticket_id = new_t.id
        if old.final_photo:
            old.final_photo.ticket_id = new_t.id
        if old.print_order:
            old.print_order.ticket_id = new_t.id
        if old.claim_record:
            old.claim_record.ticket_id = new_t.id

        db.add(
            TicketReissue(
                old_ticket_id=old.id,
                new_ticket_id=new_t.id,
                reason=payload.reason.strip(),
                is_claim_only=already_captured,
                reissued_by_id=admin.id,
            )
        )
        log_audit(
            db,
            actor_type=admin.role,
            actor_id=str(admin.id),
            action="ticket_reissued",
            target_type="ticket",
            target_id=str(new_t.id),
            detail={"old_management_no": old.management_no, "new_management_no": new_t.management_no, "claim_only": already_captured},
        )
    return {"id": new_t.id, "management_no": new_t.management_no, "capture_code": new_t.capture_code, "is_claim_only": new_t.is_claim_only}


def _cleanup_ticket_files_and_delete(db: Session, t: Ticket, storage: Path) -> None:
    """Remove all captured/final files on disk for a ticket and delete its DB row."""
    if t.capture_session:
        photos = db.query(CapturedPhoto).filter(CapturedPhoto.session_id == t.capture_session.id).all()
        for photo in photos:
            if photo.file_path:
                try:
                    safe_join(storage, photo.file_path).unlink(missing_ok=True)
                except Exception:
                    pass
    if t.final_photo and t.final_photo.file_path:
        try:
            safe_join(storage, t.final_photo.file_path).unlink(missing_ok=True)
        except Exception:
            pass
    cap_dir = safe_join(storage, f"captures/ticket_{t.id}")
    if cap_dir.exists() and cap_dir.is_dir():
        shutil.rmtree(cap_dir, ignore_errors=True)
    final_file = safe_join(storage, f"finals/ticket_{t.id}.jpg")
    if final_file.exists():
        final_file.unlink(missing_ok=True)
    db.delete(t)


def _cleanup_empty_batches(db: Session) -> None:
    """Remove empty batches (excluding system test batch) and reset sequence if none remain."""
    db.flush()
    active_batch_ids = {row[0] for row in db.query(Ticket.batch_id).distinct().all()}
    empty_batches = (
        db.query(TicketBatch)
        .filter(TicketBatch.name != "__SYSTEM_TEST_PRINT__")
        .all()
    )
    for b in empty_batches:
        if b.id not in active_batch_ids:
            db.delete(b)
    db.flush()
    if db.query(TicketBatch).count() == 0:
        try:
            from sqlalchemy import text

            db.execute(text("DELETE FROM sqlite_sequence WHERE name = 'ticket_batches'"))
        except Exception:
            pass


def reset_ticket_internal_data(db: Session, t: Ticket, storage: Path) -> None:
    """Clear all capture, recipient, print, note, and file data for a ticket while keeping its code/QR/distribution."""
    if t.print_order:
        active_jobs = (
            db.query(PrintJob)
            .filter(PrintJob.order_id == t.print_order.id, PrintJob.status.in_(["locked", "downloading", "printing"]))
            .count()
        )
        if active_jobs > 0:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="현재 프린터에 전달되어 인화 중인 작업이 있습니다. 인화 완료 후 초기화하세요.",
            )

    # Release only unconsumed paper reservation; already-printed paper remains counted in inventory
    release_reservation(db, t.id, note="티켓 데이터 초기화(코드 유지) 미사용 예약 반환")
    db.query(InventoryReservation).filter(InventoryReservation.ticket_id == t.id).delete()

    job_ids: List[int] = []
    if t.print_order:
        job_ids = [j.id for j in db.query(PrintJob.id).filter(PrintJob.order_id == t.print_order.id).all()]

    db.query(ErrorLog).filter(ErrorLog.ticket_id == t.id).update({ErrorLog.ticket_id: None}, synchronize_session=False)
    if job_ids:
        db.query(ErrorLog).filter(ErrorLog.job_id.in_(job_ids)).update({ErrorLog.job_id: None}, synchronize_session=False)
        db.query(PrintJobEvent).filter(PrintJobEvent.job_id.in_(job_ids)).delete(synchronize_session=False)
        db.query(PrintJobUnit).filter(PrintJobUnit.job_id.in_(job_ids)).delete(synchronize_session=False)
        db.query(PrintJob).filter(PrintJob.id.in_(job_ids)).delete(synchronize_session=False)

    db.query(ClaimRecord).filter(ClaimRecord.ticket_id == t.id).delete()
    if t.print_order:
        db.query(PrintOrder).filter(PrintOrder.id == t.print_order.id).delete()

    db.query(FinalPhoto).filter(FinalPhoto.ticket_id == t.id).delete()
    session_ids = [s.id for s in db.query(CaptureSession.id).filter(CaptureSession.ticket_id == t.id).all()]
    if session_ids:
        db.query(CapturedPhoto).filter(CapturedPhoto.session_id.in_(session_ids)).delete(synchronize_session=False)
    db.query(CaptureSession).filter(CaptureSession.ticket_id == t.id).delete()
    db.query(Recipient).filter(Recipient.ticket_id == t.id).delete()
    db.query(AdminNote).filter(AdminNote.ticket_id == t.id).delete()
    db.query(ContactRecord).filter(ContactRecord.ticket_id == t.id).delete()

    cap_dir = safe_join(storage, f"captures/ticket_{t.id}")
    if cap_dir.exists() and cap_dir.is_dir():
        shutil.rmtree(cap_dir, ignore_errors=True)
    final_file = safe_join(storage, f"finals/ticket_{t.id}.jpg")
    if final_file.exists():
        final_file.unlink(missing_ok=True)

    t.status = "normal"
    t.capture_status = "not_started"
    t.queue_number = None
    t.display_queue_no = None
    t.is_claim_only = False
    t.void_reason = None
    t.void_by_id = None
    t.void_at = None
    t.used_at = None
    t.is_important = False
    t.is_lost = False
    t.contact_status = "none"


@router.post("/{ticket_id}/reset")
def reset_single_ticket_data(
    ticket_id: int,
    auth: Tuple[Admin, AdminSession] = Depends(require_reauth),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    storage = get_settings().storage_path

    with immediate_tx(db):
        t = db.query(Ticket).filter(Ticket.id == ticket_id).first()
        if not t:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="티켓을 찾을 수 없습니다.")
        reset_ticket_internal_data(db, t, storage)
        log_audit(
            db,
            actor_type=admin.role,
            actor_id=str(admin.id),
            action="ticket_internal_data_reset",
            target_type="ticket",
            target_id=t.management_no,
            detail={"ticket_id": t.id, "capture_code": t.capture_code},
        )
    return {"ok": True, "ticket_id": ticket_id}


@router.delete("/{ticket_id}")
def delete_ticket_permanently(
    ticket_id: int,
    payload: DeleteTicketRequest,
    auth: Tuple[Admin, AdminSession] = Depends(require_reauth),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    storage = get_settings().storage_path

    with immediate_tx(db):
        t = db.query(Ticket).filter(Ticket.id == ticket_id).first()
        if not t:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="티켓을 찾을 수 없습니다.")
        if payload.confirm_management_no.strip().upper() != t.management_no:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="관리번호 확인 입력이 일치하지 않습니다.")

        if t.print_order:
            active_jobs = (
                db.query(PrintJob)
                .filter(PrintJob.order_id == t.print_order.id, PrintJob.status.in_(["locked", "downloading", "printing"]))
                .count()
            )
            if active_jobs > 0:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="현재 프린터에 전달되어 인화 중인 작업이 있습니다. 인화 상태 확인 후 삭제하세요.")

        release_reservation(db, t.id, note="티켓 영구 삭제 반환")

        # Retire identifiers so they are never reissued
        for kind, val in (("qr_token", t.qr_token), ("capture_code", t.capture_code), ("management_no", t.management_no)):
            if not db.query(RetiredIdentifier).filter(RetiredIdentifier.kind == kind, RetiredIdentifier.value == val).first():
                db.add(RetiredIdentifier(kind=kind, value=val))

        mgmt = t.management_no
        _cleanup_ticket_files_and_delete(db, t, storage)
        _cleanup_empty_batches(db)
        log_audit(
            db,
            actor_type=admin.role,
            actor_id=str(admin.id),
            action="ticket_permanently_deleted",
            target_type="ticket",
            target_id=mgmt,
            detail={"management_no": mgmt},
        )
    return {"ok": True}


@router.post("/bulk")
def bulk_ticket_action(
    payload: BulkActionRequest,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, sess = auth
    if payload.action in ("delete", "reset"):
        action_label = "일괄 영구 삭제" if payload.action == "delete" else "일괄 내부 초기화"
        if admin.role != "super_admin" or not sess.reauth_until or sess.reauth_until.replace(tzinfo=timezone.utc) <= datetime.now(timezone.utc):
            raise HTTPException(status_code=status.HTTP_428_PRECONDITION_REQUIRED, detail=f"{action_label}를 위해 비밀번호 재인증이 필요합니다.")
        sess.reauth_until = None
        db.commit()

    tickets = db.query(Ticket).filter(Ticket.id.in_(payload.ticket_ids)).all()
    updated = 0
    now = datetime.now(timezone.utc)
    storage = get_settings().storage_path
    for t in tickets:
        if payload.action == "distribute":
            t.distribution_status = "distributed"
            t.distributed_at = now
            updated += 1
        elif payload.action == "undistribute":
            t.distribution_status = "undistributed"
            t.distributed_at = None
            updated += 1
        elif payload.action == "add_note" and payload.note:
            db.add(AdminNote(ticket_id=t.id, author_id=admin.id, content=payload.note.strip()))
            updated += 1
        elif payload.action == "claim":
            if t.print_order and t.print_order.confirmed_copies > 0:
                cr = t.claim_record or ClaimRecord(ticket_id=t.id)
                cr.status = "claimed"
                cr.delivered_copies = t.print_order.confirmed_copies
                cr.handled_by_id = admin.id
                cr.claimed_at = now
                db.add(cr)
                updated += 1
        elif payload.action == "delete":
            if t.print_order:
                active_jobs = (
                    db.query(PrintJob)
                    .filter(PrintJob.order_id == t.print_order.id, PrintJob.status.in_(["locked", "downloading", "printing"]))
                    .count()
                )
                if active_jobs > 0:
                    continue
            release_reservation(db, t.id, note="일괄 영구 삭제 반환")
            for kind, val in (("qr_token", t.qr_token), ("capture_code", t.capture_code), ("management_no", t.management_no)):
                if not db.query(RetiredIdentifier).filter(RetiredIdentifier.kind == kind, RetiredIdentifier.value == val).first():
                    db.add(RetiredIdentifier(kind=kind, value=val))
            _cleanup_ticket_files_and_delete(db, t, storage)
            updated += 1
        elif payload.action == "reset":
            if t.print_order:
                active_jobs = (
                    db.query(PrintJob)
                    .filter(PrintJob.order_id == t.print_order.id, PrintJob.status.in_(["locked", "downloading", "printing"]))
                    .count()
                )
                if active_jobs > 0:
                    continue
            reset_ticket_internal_data(db, t, storage)
            updated += 1
    if payload.action == "delete" and updated > 0:
        _cleanup_empty_batches(db)
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action=f"bulk_{payload.action}", detail={"count": updated})
    db.commit()
    return {"ok": True, "updated": updated}


@router.delete("/{ticket_id}/notes/{note_id}")
def delete_ticket_note(
    ticket_id: int,
    note_id: int,
    auth: Tuple[Admin, AdminSession] = Depends(require_reauth),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    note = db.query(AdminNote).filter(AdminNote.id == note_id, AdminNote.ticket_id == ticket_id).first()
    if not note:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="메모를 찾을 수 없습니다.")
    db.delete(note)
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="admin_note_deleted", target_type="ticket", target_id=str(ticket_id), detail={"note_id": note_id})
    db.commit()
    return {"ok": True}


@router.delete("/{ticket_id}/contacts/{contact_id}")
def delete_ticket_contact(
    ticket_id: int,
    contact_id: int,
    auth: Tuple[Admin, AdminSession] = Depends(require_reauth),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    contact = db.query(ContactRecord).filter(ContactRecord.id == contact_id, ContactRecord.ticket_id == ticket_id).first()
    if not contact:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="연락 기록을 찾을 수 없습니다.")
    db.delete(contact)
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="contact_record_deleted", target_type="ticket", target_id=str(ticket_id), detail={"contact_id": contact_id})
    db.commit()
    return {"ok": True}
