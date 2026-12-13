from __future__ import annotations

import json
import shutil
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import safe_join
from app.models import AuditLog, ErrorLog, Frame, PrintAgent, PrintOrder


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


def ensure_active_error(
    db: Session,
    *,
    source: str,
    code: str,
    message: str,
    severity: str = "warning",
) -> None:
    existing = (
        db.query(ErrorLog)
        .filter(ErrorLog.source == source, ErrorLog.code == code, ErrorLog.resolved.is_(False))
        .first()
    )
    if existing:
        if existing.message != message:
            existing.message = message
        return
    log_error(db, source=source, code=code, message=message, severity=severity)


def resolve_errors(
    db: Session,
    *,
    source: Optional[str] = None,
    code: Optional[str] = None,
) -> None:
    q = db.query(ErrorLog).filter(ErrorLog.resolved.is_(False))
    if source is not None:
        q = q.filter(ErrorLog.source == source)
    if code is not None:
        q = q.filter(ErrorLog.code == code)
    q.update({"resolved": True, "resolved_at": datetime.now(timezone.utc)}, synchronize_session=False)


def reconcile_system_health(db: Session) -> None:
    settings = get_settings()
    storage = settings.storage_path
    now = datetime.now(timezone.utc)

    # 1. Storage space check
    try:
        free_gb = round(shutil.disk_usage(storage).free / (1024**3), 2)
        if free_gb < 1.0:
            ensure_active_error(
                db,
                source="system",
                code="DISK_LOW",
                message=f"저장공간이 부족합니다 (여유 {free_gb} GB). 불필요한 파일을 정리하세요.",
                severity="error",
            )
        else:
            resolve_errors(db, source="system", code="DISK_LOW")
    except Exception:
        pass

    # 2. Active frames check
    frames = db.query(Frame).filter(Frame.is_active.is_(True)).all()
    frames_ok = all(safe_join(storage / "frames", f.bg_filename).exists() for f in frames) if frames else False
    if not frames or not frames_ok:
        msg = "활성화된 프레임이 없습니다. 프레임 관리에서 프레임을 등록하세요." if not frames else "일부 프레임 이미지 파일이 저장공간에서 누락되었습니다."
        ensure_active_error(
            db,
            source="system",
            code="FRAMES_MISSING",
            message=msg,
            severity="warning",
        )
    else:
        resolve_errors(db, source="system", code="FRAMES_MISSING")

    # 3. Print Agent & Printer status check
    agents = db.query(PrintAgent).filter(PrintAgent.is_active.is_(True)).all()
    if not agents:
        resolve_errors(db, source="agent", code="AGENT_OFFLINE")
        resolve_errors(db, source="printer")
    else:
        online_agents = []
        for a in agents:
            ls = a.last_seen_at.replace(tzinfo=timezone.utc) if a.last_seen_at and a.last_seen_at.tzinfo is None else a.last_seen_at
            if ls and (now - ls) <= timedelta(seconds=20):
                online_agents.append(a)
        if not online_agents:
            ensure_active_error(
                db,
                source="agent",
                code="AGENT_OFFLINE",
                message="등록된 Print Agent가 오프라인 상태입니다. 인화 PC의 Print Agent 실행 상태를 확인하세요.",
                severity="warning",
            )
        else:
            resolve_errors(db, source="agent", code="AGENT_OFFLINE")
            if any(a.printer_status in ("connected", "printing") for a in online_agents):
                resolve_errors(db, source="printer")

    # 4. Print job errors check
    failed_orders = db.query(PrintOrder).filter(PrintOrder.status.in_(["failed", "needs_check"])).count()
    if failed_orders == 0:
        resolve_errors(db, source="print")

    db.commit()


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


def ensure_active_error(
    db: Session,
    *,
    source: str,
    code: str,
    message: str,
    severity: str = "warning",
) -> None:
    existing = (
        db.query(ErrorLog)
        .filter(ErrorLog.source == source, ErrorLog.code == code, ErrorLog.resolved.is_(False))
        .first()
    )
    if existing:
        if existing.message != message:
            existing.message = message
        return
    log_error(db, source=source, code=code, message=message, severity=severity)


def resolve_errors(
    db: Session,
    *,
    source: Optional[str] = None,
    code: Optional[str] = None,
) -> None:
    q = db.query(ErrorLog).filter(ErrorLog.resolved.is_(False))
    if source is not None:
        q = q.filter(ErrorLog.source == source)
    if code is not None:
        q = q.filter(ErrorLog.code == code)
    q.update({"resolved": True, "resolved_at": datetime.now(timezone.utc)}, synchronize_session=False)


def reconcile_system_health(db: Session) -> None:
    settings = get_settings()
    storage = settings.storage_path
    now = datetime.now(timezone.utc)

    # 1. Storage space check
    try:
        free_gb = round(shutil.disk_usage(storage).free / (1024**3), 2)
        if free_gb < 1.0:
            ensure_active_error(
                db,
                source="system",
                code="DISK_LOW",
                message=f"저장공간이 부족합니다 (여유 {free_gb} GB). 불필요한 파일을 정리하세요.",
                severity="error",
            )
        else:
            resolve_errors(db, source="system", code="DISK_LOW")
    except Exception:
        pass

    # 2. Active frames check
    frames = db.query(Frame).filter(Frame.is_active.is_(True)).all()
    frames_ok = all(safe_join(storage / "frames", f.bg_filename).exists() for f in frames) if frames else False
    if not frames or not frames_ok:
        msg = "활성화된 프레임이 없습니다. 프레임 관리에서 프레임을 등록하세요." if not frames else "일부 프레임 이미지 파일이 저장공간에서 누락되었습니다."
        ensure_active_error(
            db,
            source="system",
            code="FRAMES_MISSING",
            message=msg,
            severity="warning",
        )
    else:
        resolve_errors(db, source="system", code="FRAMES_MISSING")

    # 3. Print Agent & Printer status check
    agents = db.query(PrintAgent).filter(PrintAgent.is_active.is_(True)).all()
    if not agents:
        resolve_errors(db, source="agent", code="AGENT_OFFLINE")
        resolve_errors(db, source="printer")
    else:
        online_agents = []
        for a in agents:
            ls = a.last_seen_at.replace(tzinfo=timezone.utc) if a.last_seen_at and a.last_seen_at.tzinfo is None else a.last_seen_at
            if ls and (now - ls) <= timedelta(seconds=20):
                online_agents.append(a)
        if not online_agents:
            ensure_active_error(
                db,
                source="agent",
                code="AGENT_OFFLINE",
                message="등록된 Print Agent가 오프라인 상태입니다. 인화 PC의 Print Agent 실행 상태를 확인하세요.",
                severity="warning",
            )
        else:
            resolve_errors(db, source="agent", code="AGENT_OFFLINE")
            if any(a.printer_status in ("connected", "printing") for a in online_agents):
                resolve_errors(db, source="printer")

    # 4. Print job errors check
    failed_orders = db.query(PrintOrder).filter(PrintOrder.status.in_(["failed", "needs_check"])).count()
    if failed_orders == 0:
        resolve_errors(db, source="print")

    db.commit()
