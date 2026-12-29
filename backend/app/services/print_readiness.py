from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Dict

from sqlalchemy import desc
from sqlalchemy.orm import Session

from app.core.security import iso_utc
from app.models import PrintAgent, PrintJob, PrintOrder
from app.services.settings_service import get_setting


def get_equipment_readiness(db: Session) -> Dict[str, Any]:
    now = datetime.now(timezone.utc)
    agents = db.query(PrintAgent).filter(PrintAgent.is_active.is_(True), PrintAgent.is_approved.is_(True)).all()

    active_agent = None
    agent_online = False
    for a in agents:
        ls = a.last_seen_at.replace(tzinfo=timezone.utc) if a.last_seen_at and a.last_seen_at.tzinfo is None else a.last_seen_at
        online = bool(ls and (now - ls) <= timedelta(seconds=20))
        if online:
            active_agent = a
            agent_online = True
            break
        if active_agent is None:
            active_agent = a

    queue_paused = bool(get_setting(db, "print_queue_paused", False))
    global_auto = bool(get_setting(db, "auto_print_enabled", True))
    agent_auto = bool(active_agent.auto_print_enabled) if active_agent and agent_online else False
    printer_status = active_agent.printer_status if (active_agent and agent_online) else "unknown"
    printer_ready = agent_online and printer_status in ("connected", "printing")
    print_ready = agent_online and printer_ready and global_auto and agent_auto and not queue_paused

    delay_reason = None
    if queue_paused:
        delay_reason = "인화 대기열 일시정지"
    elif not agent_online:
        delay_reason = "Print Agent 오프라인"
    elif not printer_ready:
        delay_reason = f"프린터 미준비 ({printer_status})"
    elif not (global_auto and agent_auto):
        delay_reason = "자동 인화 비활성화"

    return {
        "agent_online": agent_online,
        "agent_name": active_agent.name if active_agent else None,
        "printer_name": active_agent.selected_printer if active_agent else None,
        "printer_status": printer_status,
        "printer_ready": printer_ready,
        "auto_print_enabled": global_auto and agent_auto,
        "queue_paused": queue_paused,
        "print_ready": print_ready,
        "delay_reason": delay_reason,
        "last_seen_at": iso_utc(active_agent.last_seen_at) if active_agent else None,
    }


def estimate_seconds_per_sheet(db: Session) -> int:
    """Measure recent average print duration per sheet; fallback to configured default."""
    fallback = int(get_setting(db, "estimated_seconds_per_sheet", 41))
    recent_jobs = (
        db.query(PrintJob)
        .join(PrintOrder, PrintJob.order_id == PrintOrder.id)
        .filter(
            PrintOrder.is_mock.is_(False),
            PrintJob.status == "completed",
            PrintJob.started_at.is_not(None),
            PrintJob.completed_at.is_not(None),
            PrintJob.copies_confirmed > 0,
        )
        .order_by(desc(PrintJob.id))
        .limit(10)
        .all()
    )
    total_sec = 0.0
    total_copies = 0
    for j in recent_jobs:
        sa = j.started_at.replace(tzinfo=timezone.utc) if j.started_at.tzinfo is None else j.started_at
        ca = j.completed_at.replace(tzinfo=timezone.utc) if j.completed_at.tzinfo is None else j.completed_at
        diff = (ca - sa).total_seconds()
        if 1.0 <= diff <= 600.0:
            total_sec += diff
            total_copies += int(j.copies_confirmed)
    if total_copies > 0:
        return max(5, min(300, round(total_sec / total_copies)))
    return max(5, fallback)


def estimate_queue_wait_seconds(db: Session, pending_sheets: int, extra_copies: int = 0) -> int:
    """Compute real-time remaining wait seconds for the current queue, subtracting active job elapsed time."""
    sec_per_sheet = estimate_seconds_per_sheet(db)
    total = (max(0, pending_sheets) + max(0, extra_copies)) * sec_per_sheet
    if total <= 0:
        return 0

    now = datetime.now(timezone.utc)
    active_job = (
        db.query(PrintJob)
        .join(PrintOrder, PrintJob.order_id == PrintOrder.id)
        .filter(
            PrintOrder.is_mock.is_(False),
            PrintJob.status.in_(["downloading", "printing"]),
            PrintJob.started_at.is_not(None),
        )
        .order_by(desc(PrintJob.id))
        .first()
    )
    if active_job and active_job.started_at:
        sa = active_job.started_at.replace(tzinfo=timezone.utc) if active_job.started_at.tzinfo is None else active_job.started_at
        elapsed = max(0, int((now - sa).total_seconds()))
        cap = sec_per_sheet * max(1, int(active_job.copies_requested or 1))
        total -= min(cap, elapsed)
    return max(0, total)
