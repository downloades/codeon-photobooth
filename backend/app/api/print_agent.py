from __future__ import annotations

import hashlib
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import asc
from sqlalchemy.orm import Session, joinedload

from app.core.config import get_settings
from app.core.database import get_db, immediate_tx
from app.core.deps import get_current_admin, get_current_agent, require_reauth, require_super_admin
from app.core.security import generate_secure_token, hash_token, safe_join
from app.models import (
    Admin,
    AdminSession,
    ErrorLog,
    FinalPhoto,
    PrintAgent,
    PrintJob,
    PrintJobEvent,
    PrintJobUnit,
    PrintOrder,
    Ticket,
)
from app.services.audit_service import ensure_active_error, log_audit, log_error, resolve_errors
from app.services.image_service import generate_test_print_image
from app.services.inventory_service import consume_printed_sheets, release_reservation
from app.services.settings_service import get_all_settings, get_setting, set_settings

router = APIRouter(tags=["print-agent"])


class HeartbeatRequest(BaseModel):
    status: str = Field(default="online", pattern="^(online|paused)$")
    version: Optional[str] = Field(default=None, max_length=32)
    selected_printer: Optional[str] = Field(default=None, max_length=160)
    printer_status: str = Field(default="unknown", max_length=24)
    paper_status: str = Field(default="unknown", max_length=32)
    ink_status: str = Field(default="unknown", max_length=32)
    auto_print_enabled: bool = True
    last_error: Optional[str] = Field(default=None, max_length=500)
    printer_uuid: Optional[str] = Field(default=None, max_length=128)
    public_ip: Optional[str] = Field(default=None, max_length=64)
    local_ip: Optional[str] = Field(default=None, max_length=64)


class UnitReport(BaseModel):
    unit_uid: str
    status: str = Field(..., pattern="^(pending|sent_to_spooler|confirmed|failed|uncertain)$")
    paper_consumed: bool = False
    error_message: Optional[str] = Field(default=None, max_length=300)


class JobReportRequest(BaseModel):
    status: str = Field(..., pattern="^(downloading|printing|needs_check|completed|failed)$")
    error_message: Optional[str] = Field(default=None, max_length=500)
    units: List[UnitReport] = Field(default_factory=list)


class RegisterAgentRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=64)
    device_name: str = Field(..., min_length=1, max_length=120)


class UpdateAgentRequest(BaseModel):
    is_approved: Optional[bool] = None
    is_active: Optional[bool] = None


class ConfirmJobRequest(BaseModel):
    confirmed_copies: Optional[int] = Field(default=None, ge=0, le=20)
    add_confirmed_copies: Optional[int] = Field(default=None, ge=0, le=20)
    defective_copies: int = Field(default=0, ge=0, le=20)
    manual_confirm: bool = False
    note: Optional[str] = Field(default=None, max_length=255)


class RetryJobRequest(BaseModel):
    copies: Optional[int] = Field(default=None, ge=1, le=20)
    reason: str = Field(..., min_length=1, max_length=255)


class PauseQueueRequest(BaseModel):
    reason: str = Field(default="운영자 일시정지", max_length=255)


class PriorityRequest(BaseModel):
    priority: int = Field(..., ge=1, le=1000)


@router.post("/api/agent/heartbeat")
def agent_heartbeat(
    payload: HeartbeatRequest,
    request: Request,
    agent: PrintAgent = Depends(get_current_agent),
    db: Session = Depends(get_db),
):
    now = datetime.now(timezone.utc)
    prev_printer = agent.printer_status
    agent.status = payload.status
    agent.version = payload.version
    agent.selected_printer = payload.selected_printer
    agent.printer_status = payload.printer_status
    agent.paper_status = payload.paper_status
    agent.ink_status = payload.ink_status
    agent.auto_print_enabled = payload.auto_print_enabled
    agent.last_error = payload.last_error
    agent.last_seen_at = now

    xff = request.headers.get("X-Forwarded-For")
    client_ip = xff.split(",")[0].strip() if xff else (request.client.host if request.client else None)
    meta = dict(get_setting(db, "agent_runtime_meta", {}) or {})
    meta[str(agent.id)] = {
        "printer_uuid": payload.printer_uuid,
        "ip_address": payload.public_ip or client_ip,
        "local_ip": payload.local_ip,
        "client_ip": client_ip,
    }
    set_settings(db, {"agent_runtime_meta": meta})

    if payload.paper_status == "empty":
        if not bool(get_setting(db, "print_queue_paused", False)):
            set_settings(
                db,
                {
                    "print_queue_paused": True,
                    "print_queue_paused_reason": "프린터 용지 부족 자동 일시정지",
                    "print_queue_auto_paused_paper": True,
                },
            )
            log_audit(db, actor_type="system", actor_id=str(agent.id), action="print_queue_auto_paused_paper")
    elif payload.printer_status in ("connected", "printing") and payload.paper_status == "ok":
        if bool(get_setting(db, "print_queue_auto_paused_paper", False)):
            set_settings(
                db,
                {
                    "print_queue_paused": False,
                    "print_queue_auto_paused_paper": False,
                },
            )
            log_audit(db, actor_type="system", actor_id=str(agent.id), action="print_queue_auto_resumed_paper")

    if payload.printer_status in ("disconnected", "offline", "error"):
        ensure_active_error(
            db,
            source="printer",
            code=f"PRINTER_{payload.printer_status.upper()}",
            message=f"프린터 상태 이상: {payload.printer_status} ({payload.selected_printer or '미선택'})",
            severity="warning" if payload.printer_status == "disconnected" else "error",
        )
    elif payload.printer_status in ("connected", "printing"):
        resolve_errors(db, source="printer")
    db.commit()
    return {
        "ok": True,
        "queue_paused": bool(get_setting(db, "print_queue_paused", False)),
        "poll_ms": int(get_setting(db, "agent_poll_ms", 1500)),
        "heartbeat_ms": int(get_setting(db, "agent_heartbeat_ms", 5000)),
    }


@router.post("/api/agent/poll")
def agent_poll_job(
    agent: PrintAgent = Depends(get_current_agent),
    db: Session = Depends(get_db),
):
    agent.last_seen_at = datetime.now(timezone.utc)
    if bool(get_setting(db, "print_queue_paused", False)) or not agent.auto_print_enabled:
        db.commit()
        return {"job": None, "queue_paused": True}

    if agent.printer_status in ("disconnected", "offline", "error"):
        db.commit()
        return {"job": None, "queue_paused": False, "printer_blocked": True}

    with immediate_tx(db):
        # Recover stale locked jobs (locked > 45s without starting printing) so transient agent/network drops never swallow a job
        stale_cutoff = datetime.now(timezone.utc) - timedelta(seconds=45)
        stale_jobs = (
            db.query(PrintJob)
            .options(joinedload(PrintJob.order))
            .filter(PrintJob.status == "locked", PrintJob.locked_at.is_not(None), PrintJob.locked_at < stale_cutoff)
            .all()
        )
        for sj in stale_jobs:
            sj.status = "queued"
            sj.agent_id = None
            sj.locked_at = None
            if sj.order and sj.order.status == "preparing":
                sj.order.status = "queued"
            db.add(PrintJobEvent(job_id=sj.id, event_type="requeued", message="에이전트 응답 지연으로 자동 대기열 복구"))

        # Find next queued non-mock job ordered by PrintOrder.priority, PrintJob.id
        job = (
            db.query(PrintJob)
            .join(PrintOrder, PrintJob.order_id == PrintOrder.id)
            .options(joinedload(PrintJob.units), joinedload(PrintJob.order).joinedload(PrintOrder.ticket))
            .filter(PrintJob.status == "queued", PrintOrder.is_mock.is_(False))
            .order_by(asc(PrintOrder.priority), asc(PrintJob.id))
            .first()
        )
        if not job:
            return {"job": None, "queue_paused": False}

        now = datetime.now(timezone.utc)
        job.status = "locked"
        job.agent_id = agent.id
        job.locked_at = now
        if not job.started_at:
            job.started_at = now

        if job.order.status == "queued":
            job.order.status = "preparing"
            if not job.order.started_at:
                job.order.started_at = now

        db.add(PrintJobEvent(job_id=job.id, agent_id=agent.id, event_type="locked", message=f"에이전트({agent.name})가 작업 수신"))

        sha256 = None
        if job.job_type != "test" and job.order.final_photo_id:
            fp = db.query(FinalPhoto).filter(FinalPhoto.id == job.order.final_photo_id).first()
            sha256 = fp.sha256 if fp else None

        cfg = get_all_settings(db)
        return {
            "queue_paused": False,
            "job": {
                "job_id": job.id,
                "order_id": job.order_id,
                "job_type": job.job_type,
                "display_queue_no": job.order.ticket.display_queue_no if job.order.ticket else "TEST",
                "copies_requested": job.copies_requested,
                "units": [
                    {"unit_index": u.unit_index, "unit_uid": u.unit_uid, "status": u.status}
                    for u in sorted(job.units, key=lambda x: x.unit_index)
                ],
                "image_url": f"/api/agent/jobs/{job.id}/image",
                "image_sha256": sha256,
                "print_settings": {
                    "orientation": cfg["print_orientation"],
                    "offset_x_mm": cfg["print_offset_x_mm"],
                    "offset_y_mm": cfg["print_offset_y_mm"],
                },
            },
        }


@router.get("/api/agent/jobs/{job_id}/image")
def agent_download_image(
    job_id: int,
    agent: PrintAgent = Depends(get_current_agent),
    db: Session = Depends(get_db),
):
    job = db.query(PrintJob).options(joinedload(PrintJob.order)).filter(PrintJob.id == job_id).first()
    if not job:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="인화 작업을 찾을 수 없습니다.")
    if job.agent_id is not None and job.agent_id != agent.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="다른 에이전트에 할당된 작업입니다.")

    storage = get_settings().storage_path
    if job.job_type == "test":
        test_path = generate_test_print_image(safe_join(storage, "temp/test_print_cp1500.jpg"))
        sha = hashlib.sha256(test_path.read_bytes()).hexdigest()
        return FileResponse(test_path, media_type="image/jpeg", headers={"X-Image-SHA256": sha, "Cache-Control": "no-store"})

    fp = db.query(FinalPhoto).filter(FinalPhoto.id == job.order.final_photo_id).first()
    if not fp:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="인화할 최종 이미지가 없습니다.")
    path = safe_join(storage, fp.file_path)
    if not path.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="이미지 파일이 디스크에 없습니다.")
    return FileResponse(path, media_type="image/jpeg", headers={"X-Image-SHA256": fp.sha256, "Cache-Control": "no-store"})


@router.post("/api/agent/jobs/{job_id}/report")
def agent_report_job(
    job_id: int,
    payload: JobReportRequest,
    agent: PrintAgent = Depends(get_current_agent),
    db: Session = Depends(get_db),
):
    with immediate_tx(db):
        job = (
            db.query(PrintJob)
            .options(joinedload(PrintJob.units), joinedload(PrintJob.order))
            .filter(PrintJob.id == job_id)
            .first()
        )
        if not job:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="인화 작업을 찾을 수 없습니다.")

        unit_map = {u.unit_uid: u for u in job.units}
        newly_confirmed = 0
        newly_defective = 0

        for ur in payload.units:
            u = unit_map.get(ur.unit_uid)
            if not u:
                continue
            prev_status = u.status
            u.status = ur.status
            u.error_message = ur.error_message
            if prev_status != "confirmed" and ur.status == "confirmed":
                newly_confirmed += 1
            elif prev_status != "failed" and ur.status == "failed" and ur.paper_consumed:
                newly_defective += 1

        # Recompute job totals from units
        sent_cnt = sum(1 for u in job.units if u.status in ("sent_to_spooler", "confirmed", "uncertain"))
        conf_cnt = sum(1 for u in job.units if u.status == "confirmed")
        fail_cnt = sum(1 for u in job.units if u.status == "failed")

        job.copies_sent_to_spooler = sent_cnt
        job.copies_confirmed = conf_cnt
        job.copies_failed = fail_cnt
        job.status = payload.status
        job.error_message = payload.error_message
        if payload.status in ("completed", "failed"):
            job.completed_at = datetime.now(timezone.utc)

        is_test = job.job_type == "test" or job.order.is_test
        ticket_id = job.order.ticket_id if job.job_type != "test" else None

        if newly_confirmed > 0:
            consume_printed_sheets(
                db,
                count=newly_confirmed,
                ticket_id=ticket_id,
                is_test=is_test,
                note=f"인화 완료 확인 ({newly_confirmed}매, 작업 #{job.id})",
            )
        if newly_defective > 0:
            consume_printed_sheets(
                db,
                count=newly_defective,
                ticket_id=ticket_id,
                is_defective=True,
                note=f"인화 실패 용지 소모 ({newly_defective}매, 작업 #{job.id})",
            )

        # Update parent PrintOrder
        order = job.order
        if job.job_type != "test":
            all_jobs = db.query(PrintJob).filter(PrintJob.order_id == order.id).all()
            order.confirmed_copies = sum(j.copies_confirmed for j in all_jobs)
            order.failed_copies = sum(j.copies_failed for j in all_jobs)
            if order.confirmed_copies >= order.requested_copies and payload.status == "completed":
                order.status = "completed"
                order.completed_at = datetime.now(timezone.utc)
            elif payload.status == "needs_check":
                order.status = "needs_check"
            elif payload.status == "failed":
                order.status = "failed"
            elif payload.status in ("downloading", "printing"):
                order.status = "printing"

        db.add(
            PrintJobEvent(
                job_id=job.id,
                agent_id=agent.id,
                event_type=payload.status,
                message=payload.error_message or f"상태 변경: {payload.status} (확인 {conf_cnt}/{job.copies_requested})",
            )
        )
        if payload.status in ("failed", "needs_check"):
            log_error(
                db,
                source="print",
                severity="error" if payload.status == "failed" else "warning",
                code=f"PRINT_{payload.status.upper()}",
                message=payload.error_message or f"인화 작업 #{job.id} {payload.status}",
                ticket_id=ticket_id,
                job_id=job.id,
            )

    return {"ok": True}


# ---------------- Admin Print Agent & Queue Management ----------------

@router.get("/api/admin/agents")
def list_agents(
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    now = datetime.now(timezone.utc)
    agents = db.query(PrintAgent).order_by(PrintAgent.id.asc()).all()
    meta_map = get_setting(db, "agent_runtime_meta", {}) or {}
    out = []
    for a in agents:
        last_seen = a.last_seen_at.replace(tzinfo=timezone.utc) if a.last_seen_at and a.last_seen_at.tzinfo is None else a.last_seen_at
        is_online = bool(last_seen and (now - last_seen) <= timedelta(seconds=20))
        ameta = meta_map.get(str(a.id)) or {}
        out.append(
            {
                "id": a.id,
                "name": a.name,
                "device_name": a.device_name,
                "is_approved": a.is_approved,
                "is_active": a.is_active,
                "is_online": is_online,
                "status": "online" if is_online and a.status == "online" else ("paused" if is_online and a.status == "paused" else "offline"),
                "version": a.version,
                "selected_printer": a.selected_printer,
                "printer_uuid": ameta.get("printer_uuid"),
                "ip_address": ameta.get("ip_address"),
                "local_ip": ameta.get("local_ip"),
                "printer_status": a.printer_status if is_online else "unknown",
                "paper_status": a.paper_status if is_online else "unknown",
                "ink_status": a.ink_status if is_online else "unknown",
                "auto_print_enabled": a.auto_print_enabled,
                "last_seen_at": a.last_seen_at.isoformat() if a.last_seen_at else None,
                "last_error": a.last_error,
            }
        )
    return out


@router.post("/api/admin/agents")
def register_agent(
    payload: RegisterAgentRequest,
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    if db.query(PrintAgent).count() >= 1:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Print Agent는 최대 1대만 등록할 수 있습니다. 기존 에이전트를 삭제한 뒤 다시 등록해 주세요.",
        )
    raw_token = generate_secure_token(32)
    agent = PrintAgent(
        name=payload.name.strip(),
        device_name=payload.device_name.strip(),
        token_hash=hash_token(raw_token),
        is_approved=True,
        is_active=True,
    )
    db.add(agent)
    db.flush()
    meta = dict(get_setting(db, "agent_runtime_meta", {}) or {})
    if meta.pop(str(agent.id), None) is not None:
        set_settings(db, {"agent_runtime_meta": meta})
    admin, _ = auth
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="print_agent_registered", detail={"name": agent.name})
    db.commit()
    return {
        "id": agent.id,
        "name": agent.name,
        "device_name": agent.device_name,
        "agent_token": raw_token,  # Shown ONCE to copy into Windows Print Agent config
    }


@router.patch("/api/admin/agents/{agent_id}")
def update_agent(
    agent_id: int,
    payload: UpdateAgentRequest,
    auth: Tuple[Admin, AdminSession] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    agent = db.query(PrintAgent).filter(PrintAgent.id == agent_id).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="에이전트를 찾을 수 없습니다.")
    if payload.is_approved is not None:
        agent.is_approved = payload.is_approved
    if payload.is_active is not None:
        agent.is_active = payload.is_active
    admin, _ = auth
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="print_agent_updated", target_id=str(agent.id))
    db.commit()
    return {"ok": True}


@router.delete("/api/admin/agents/{agent_id}")
def delete_agent(
    agent_id: int,
    auth: Tuple[Admin, AdminSession] = Depends(require_reauth),
    db: Session = Depends(get_db),
):
    agent = db.query(PrintAgent).filter(PrintAgent.id == agent_id).first()
    if not agent:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="에이전트를 찾을 수 없습니다.")
    name = agent.name
    meta = dict(get_setting(db, "agent_runtime_meta", {}) or {})
    if meta.pop(str(agent.id), None) is not None:
        set_settings(db, {"agent_runtime_meta": meta})
    db.query(ErrorLog).filter(ErrorLog.source.in_(["printer", "agent"]), ErrorLog.resolved.is_(False)).update(
        {"resolved": True, "resolved_at": datetime.now(timezone.utc)},
        synchronize_session=False,
    )
    db.delete(agent)
    admin, sess = auth
    sess.reauth_until = None
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="print_agent_deleted", detail={"name": name})
    db.commit()
    return {"ok": True}


@router.get("/api/admin/agents/download")
def download_print_agent_exe(
    variant: str = "self-contained",
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
):
    repo_root = Path(__file__).resolve().parents[3]
    folder = "self-contained" if variant != "framework-dependent" else "framework-dependent"
    exe_path = repo_root / "print-agent" / "dist" / folder / "CodeonPrintAgent.exe"
    if not exe_path.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Windows Print Agent 실행 파일을 찾을 수 없습니다.")
    return FileResponse(
        exe_path,
        media_type="application/octet-stream",
        filename=f"CodeonPrintAgent-{folder}.exe",
    )


@router.get("/api/admin/print-queue")
def get_print_queue(
    _auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    orders = (
        db.query(PrintOrder)
        .options(joinedload(PrintOrder.ticket), joinedload(PrintOrder.jobs).joinedload(PrintJob.agent))
        .order_by(asc(PrintOrder.priority), asc(PrintOrder.id))
        .limit(200)
        .all()
    )
    pending_orders = [
        o for o in orders if not o.is_test and o.status in ("queued", "preparing", "printing", "needs_check")
    ]
    total_pending_sheets = sum(max(0, o.requested_copies - o.confirmed_copies - o.failed_copies) for o in pending_orders)
    return {
        "queue_paused": bool(get_setting(db, "print_queue_paused", False)),
        "pause_reason": get_setting(db, "print_queue_pause_reason", ""),
        "poll_ms": int(get_setting(db, "poll_queue_ms", 1000)),
        "total_pending_orders": len(pending_orders),
        "total_pending_sheets": total_pending_sheets,
        "pending_sheets_warning_threshold": int(get_setting(db, "pending_sheets_warning_threshold", 30)),
        "estimated_seconds_per_sheet": int(get_setting(db, "estimated_seconds_per_sheet", 41)),
        "orders": [
            {
                "order_id": o.id,
                "ticket_id": o.ticket_id,
                "management_no": o.ticket.management_no if o.ticket else "TEST",
                "display_queue_no": o.ticket.display_queue_no if o.ticket else "TEST",
                "has_final_photo": o.final_photo_id is not None,
                "requested_copies": o.requested_copies,
                "confirmed_copies": o.confirmed_copies,
                "failed_copies": o.failed_copies,
                "remaining_copies": max(0, o.requested_copies - o.confirmed_copies),
                "status": o.status,
                "is_mock": o.is_mock,
                "is_test": o.is_test,
                "priority": o.priority,
                "created_at": o.created_at.isoformat(),
                "jobs": [
                    {
                        "job_id": j.id,
                        "job_type": j.job_type,
                        "copies_requested": j.copies_requested,
                        "copies_sent_to_spooler": j.copies_sent_to_spooler,
                        "copies_confirmed": j.copies_confirmed,
                        "copies_failed": j.copies_failed,
                        "status": j.status,
                        "agent_name": j.agent.name if j.agent else None,
                        "error_message": j.error_message,
                        "reason": j.reason,
                        "created_at": j.created_at.isoformat(),
                    }
                    for j in sorted(o.jobs, key=lambda x: x.id)
                ],
            }
            for o in orders
        ],
    }


@router.post("/api/admin/print-queue/pause")
def pause_print_queue(
    payload: PauseQueueRequest,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    set_settings(db, {"print_queue_paused": True, "print_queue_pause_reason": payload.reason})
    admin, _ = auth
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="print_queue_paused", detail={"reason": payload.reason})
    db.commit()
    return {"ok": True, "queue_paused": True}


@router.post("/api/admin/print-queue/resume")
def resume_print_queue(
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    set_settings(db, {"print_queue_paused": False, "print_queue_pause_reason": ""})
    admin, _ = auth
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="print_queue_resumed")
    db.commit()
    return {"ok": True, "queue_paused": False}


@router.post("/api/admin/print-jobs/{job_id}/confirm")
def confirm_print_job(
    job_id: int,
    payload: ConfirmJobRequest,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    with immediate_tx(db):
        job = db.query(PrintJob).options(joinedload(PrintJob.units), joinedload(PrintJob.order)).filter(PrintJob.id == job_id).first()
        if not job:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="인화 작업을 찾을 수 없습니다.")
        if job.status == "cancelled":
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="취소된 작업은 출력 확인할 수 없습니다.")
        if job.status == "queued" and not payload.manual_confirm and not job.order.is_mock:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="아직 프린터에 전달되지 않은 대기 작업입니다. 직접 수동 인화한 경우에만 '수동 출력 확인'을 사용하세요.",
            )
        if payload.manual_confirm and not (payload.note and payload.note.strip()):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="수동 출력 확인 시 사유를 입력해야 합니다.")

        remaining_unconfirmed = max(0, job.copies_requested - job.copies_confirmed)
        if payload.add_confirmed_copies is not None:
            if payload.add_confirmed_copies > remaining_unconfirmed:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"이번 확인 매수는 남은 미확인 수량({remaining_unconfirmed}매)을 초과할 수 없습니다.",
                )
            delta_confirm = payload.add_confirmed_copies
        elif payload.confirmed_copies is not None:
            target_confirm = min(payload.confirmed_copies, job.copies_requested)
            delta_confirm = max(0, target_confirm - job.copies_confirmed)
        else:
            delta_confirm = remaining_unconfirmed

        # Update pending/sent/uncertain units to confirmed
        rem = delta_confirm
        for u in sorted(job.units, key=lambda x: x.unit_index):
            if rem <= 0:
                break
            if u.status in ("pending", "sent_to_spooler", "uncertain"):
                u.status = "confirmed"
                rem -= 1

        job.copies_confirmed = sum(1 for u in job.units if u.status == "confirmed")
        job.copies_failed = sum(1 for u in job.units if u.status == "failed")
        job.status = "completed" if job.copies_confirmed >= job.copies_requested else "needs_check"
        job.completed_at = datetime.now(timezone.utc)

        is_test = job.job_type == "test" or job.order.is_test
        ticket_id = job.order.ticket_id if job.job_type != "test" else None

        if delta_confirm > 0 and not job.order.is_mock:
            consume_printed_sheets(db, count=delta_confirm, ticket_id=ticket_id, is_test=is_test, admin_id=admin.id, note=payload.note or f"운영자 인화 완료 확인 (#{job.id})")
        if payload.defective_copies > 0:
            consume_printed_sheets(db, count=payload.defective_copies, ticket_id=ticket_id, is_defective=True, admin_id=admin.id, note=payload.note or f"불량 용지 기록 (#{job.id})")

        if job.job_type != "test":
            all_jobs = db.query(PrintJob).filter(PrintJob.order_id == job.order_id).all()
            job.order.confirmed_copies = sum(j.copies_confirmed for j in all_jobs)
            if job.order.confirmed_copies >= job.order.requested_copies:
                job.order.status = "completed"
                job.order.completed_at = datetime.now(timezone.utc)

        db.add(PrintJobEvent(job_id=job.id, event_type="operator_confirmed", message=f"운영자({admin.username}) 출력 확인: {job.copies_confirmed}/{job.copies_requested}"))
        log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="print_job_confirmed", target_id=str(job.id), detail={"confirmed": job.copies_confirmed})
    return {"ok": True}


@router.post("/api/admin/print-jobs/{job_id}/retry")
def retry_or_partial_reprint(
    job_id: int,
    payload: RetryJobRequest,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    with immediate_tx(db):
        old_job = db.query(PrintJob).options(joinedload(PrintJob.order)).filter(PrintJob.id == job_id).first()
        if not old_job:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="인화 작업을 찾을 수 없습니다.")

        remaining_needed = max(1, old_job.copies_requested - old_job.copies_confirmed)
        copies = payload.copies or remaining_needed

        new_job = PrintJob(
            order_id=old_job.order_id,
            job_type="reprint",
            copies_requested=copies,
            status="queued",
            reason=payload.reason.strip(),
        )
        db.add(new_job)
        db.flush()
        for idx in range(1, copies + 1):
            db.add(PrintJobUnit(job_id=new_job.id, unit_index=idx, unit_uid=f"job{new_job.id}-u{idx}-{uuid.uuid4().hex[:8]}", status="pending"))

        if old_job.order.status in ("failed", "needs_check"):
            old_job.order.status = "queued"
            resolve_errors(db, source="print")

        db.add(PrintJobEvent(job_id=new_job.id, event_type="reprint_created", message=f"부분/재인화 등록 ({copies}매): {payload.reason}"))
        log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="print_job_reprint", target_id=str(new_job.id), detail={"copies": copies, "reason": payload.reason})
    return {"ok": True, "new_job_id": new_job.id}


@router.post("/api/admin/print-jobs/{job_id}/cancel")
def cancel_print_job(
    job_id: int,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    with immediate_tx(db):
        job = db.query(PrintJob).options(joinedload(PrintJob.order)).filter(PrintJob.id == job_id).first()
        if not job:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="인화 작업을 찾을 수 없습니다.")
        if job.status in ("locked", "downloading", "printing"):
            job.status = "needs_check"
            job.order.status = "needs_check"
            db.add(PrintJobEvent(job_id=job.id, event_type="cancel_uncertain", message="프린터 전달 후 취소 요청 -> 출력 확인 필요"))
            db.commit()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="이미 프린터에 전달된 작업이므로 취소 완료를 보장할 수 없습니다. 출력 확인 필요 상태로 전환되었습니다.",
            )
        job.status = "cancelled"
        job.completed_at = datetime.now(timezone.utc)
        if job.order and job.order.status in ("queued", "preparing", "failed", "needs_check"):
            other_active = (
                db.query(PrintJob)
                .filter(
                    PrintJob.order_id == job.order_id,
                    PrintJob.id != job.id,
                    PrintJob.status.in_(["queued", "locked", "downloading", "printing", "needs_check", "paused"]),
                )
                .count()
            )
            if other_active == 0:
                job.order.status = "cancelled"
                job.order.completed_at = datetime.now(timezone.utc)
                if job.order.ticket_id:
                    release_reservation(db, job.order.ticket_id, note="인화 작업 취소 예약 반환")
        db.add(PrintJobEvent(job_id=job.id, event_type="cancelled", message=f"운영자({admin.username})가 대기 작업 취소"))
        log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="print_job_cancelled", target_id=str(job.id))
    return {"ok": True}


@router.post("/api/admin/print-queue/clear-all")
def clear_all_print_queue(
    auth: Tuple[Admin, AdminSession] = Depends(require_reauth),
    db: Session = Depends(get_db),
):
    admin, sess = auth
    sess.reauth_until = None
    now = datetime.now(timezone.utc)
    active_job_statuses = ("queued", "locked", "downloading", "printing", "needs_check", "paused", "failed")
    active_order_statuses = ("queued", "preparing", "printing", "needs_check", "paused", "failed")
    with immediate_tx(db):
        jobs = db.query(PrintJob).filter(PrintJob.status.in_(active_job_statuses)).all()
        for job in jobs:
            job.status = "cancelled"
            job.completed_at = now
            db.add(PrintJobEvent(job_id=job.id, event_type="cancelled", message=f"운영자({admin.username})가 대기열 전체 비우기 실행"))

        orders = db.query(PrintOrder).filter(PrintOrder.status.in_(active_order_statuses)).all()
        for order in orders:
            order.status = "cancelled"
            order.completed_at = now
            if order.ticket_id:
                release_reservation(db, order.ticket_id, note="대기열 전체 비우기 예약 반환")

        resolve_errors(db, source="print")

        log_audit(
            db,
            actor_type=admin.role,
            actor_id=str(admin.id),
            action="print_queue_cleared",
            detail={"cancelled_jobs": len(jobs), "cancelled_orders": len(orders)},
        )
    return {"ok": True, "cancelled_jobs": len(jobs), "cancelled_orders": len(orders)}


@router.post("/api/admin/print-jobs/test")
def create_test_print_job(
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    admin, _ = auth
    with immediate_tx(db):
        # Create a standalone test ticket/order or attach to an internal test order
        # Use first test ticket if exists, or create a dummy PrintOrder without ticket? PrintOrder.ticket_id is NOT NULL.
        # Better: find latest test ticket or require none? Let's make sure test print works cleanly even with 0 tickets by creating a test batch if needed, OR using any ticket.
        # Actually, let's check: if there is any ticket, attach or create a dedicated system test batch!
        from app.api.tickets import _unique_identifiers
        from app.models import TicketBatch

        batch = db.query(TicketBatch).filter(TicketBatch.name == "__SYSTEM_TEST_PRINT__").first()
        if not batch:
            batch = TicketBatch(name="__SYSTEM_TEST_PRINT__", quantity=0, is_test=True, memo="테스트 인화 전용")
            db.add(batch)
            db.flush()
        qr, code, mgmt = _unique_identifiers(db, 1)[0]
        t = Ticket(
            batch_id=batch.id,
            qr_token=qr,
            capture_code=code,
            management_no=mgmt,
            status="used",
            capture_status="completed",
            is_test=True,
            display_queue_no="테스트인화",
        )
        db.add(t)
        db.flush()

        order = PrintOrder(ticket_id=t.id, requested_copies=1, status="queued", is_test=True, priority=1)
        db.add(order)
        db.flush()
        job = PrintJob(order_id=order.id, job_type="test", copies_requested=1, status="queued", reason="테스트 인화")
        db.add(job)
        db.flush()
        db.add(PrintJobUnit(job_id=job.id, unit_index=1, unit_uid=f"job{job.id}-u1-{uuid.uuid4().hex[:8]}", status="pending"))
        db.add(PrintJobEvent(job_id=job.id, event_type="test_created", message="테스트 인화 작업 등록"))
        log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="test_print_created", target_id=str(job.id))
    return {"ok": True, "job_id": job.id}


@router.post("/api/admin/print-orders/{order_id}/priority")
def update_order_priority(
    order_id: int,
    payload: PriorityRequest,
    auth: Tuple[Admin, AdminSession] = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    order = db.query(PrintOrder).filter(PrintOrder.id == order_id).first()
    if not order:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="인화 주문을 찾을 수 없습니다.")
    order.priority = payload.priority
    admin, _ = auth
    log_audit(db, actor_type=admin.role, actor_id=str(admin.id), action="print_order_priority", target_id=str(order.id), detail={"priority": payload.priority})
    db.commit()
    return {"ok": True}
