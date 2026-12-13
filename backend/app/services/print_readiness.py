from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Dict

from sqlalchemy.orm import Session

from app.models import PrintAgent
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
        "last_seen_at": active_agent.last_seen_at.isoformat() if active_agent and active_agent.last_seen_at else None,
    }
