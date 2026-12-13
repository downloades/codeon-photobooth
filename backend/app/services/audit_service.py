from __future__ import annotations

import json
from typing import Any, Dict, Optional

from sqlalchemy.orm import Session

from app.models import AuditLog, ErrorLog


def log_audit(
    db: Session,
    *,
    actor_type: str,
    actor_id: Optional[str],
    action: str,
    target_type: Optional[str] = None,
    target_id: Optional[str] = None,
    detail: Optional[Dict[str, Any]] = None,
    ip_address: Optional[str] = None,
) -> AuditLog:
    entry = AuditLog(
        actor_type=actor_type,
        actor_id=str(actor_id) if actor_id is not None else None,
        action=action,
        target_type=target_type,
        target_id=str(target_id) if target_id is not None else None,
        detail_json=json.dumps(detail, ensure_ascii=False) if detail else None,
        ip_address=ip_address,
    )
    db.add(entry)
    db.flush()
    return entry


def log_error(
    db: Session,
    *,
    source: str,
    code: str,
    message: str,
    severity: str = "error",
    ticket_id: Optional[int] = None,
    job_id: Optional[int] = None,
) -> ErrorLog:
    entry = ErrorLog(
        source=source,
        severity=severity,
        code=code,
        message=message,
        ticket_id=ticket_id,
        job_id=job_id,
    )
    db.add(entry)
    db.flush()
    return entry
