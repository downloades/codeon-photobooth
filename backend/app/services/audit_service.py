from __future__ import annotations

import json
import shutil
import time
from datetime import datetime, timedelta, timezone
from threading import Lock
from typing import Any, Dict, Optional

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import safe_join
from app.models import AuditLog, ErrorLog, Frame, PrintAgent, PrintOrder
from app.services.device_presence import get_connected_devices
from app.services.inventory_service import get_inventory_summary
from app.services.settings_service import get_all_settings, get_setting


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


def _sync_health_error(
    db: Session,
    _ack_set: set[str],
    *,
    is_problem: bool,
    source: str,
    code: str,
    message: str,
    severity: str = "warning",
) -> None:
    if is_problem:
        ensure_active_error(db, source=source, code=code, message=message, severity=severity)
    else:
        resolve_errors(db, source=source, code=code)


_HEALTH_LOCK = Lock()
_LAST_RECONCILE_TS = 0.0
_RECONCILE_MIN_INTERVAL_SEC = 4.0


def reconcile_system_health(db: Session, *, force: bool = False) -> None:
    global _LAST_RECONCILE_TS
    now_mono = time.monotonic()
    if not force:
        with _HEALTH_LOCK:
            if now_mono - _LAST_RECONCILE_TS < _RECONCILE_MIN_INTERVAL_SEC:
                return
            _LAST_RECONCILE_TS = now_mono
    else:
        with _HEALTH_LOCK:
            _LAST_RECONCILE_TS = now_mono

    settings = get_settings()
    storage = settings.storage_path
    now = datetime.now(timezone.utc)
    ack_set: set[str] = set()

    # 1. Storage space check
    try:
        free_gb = round(shutil.disk_usage(storage).free / (1024**3), 2)
        _sync_health_error(
            db,
            ack_set,
            is_problem=free_gb < 1.0,
            source="system",
            code="DISK_LOW",
            message=f"저장공간이 부족합니다 (여유 {free_gb} GB). 불필요한 파일을 정리하세요.",
            severity="error",
        )
    except Exception:
        pass

    # 2. Active frames check
    frames = db.query(Frame).filter(Frame.is_active.is_(True)).all()
    frames_ok = all(safe_join(storage / "frames", f.bg_filename).exists() for f in frames) if frames else False
    msg = "활성화된 프레임이 없습니다. 프레임 관리에서 프레임을 등록하세요." if not frames else "일부 프레임 이미지 파일이 저장공간에서 누락되었습니다."
    _sync_health_error(
        db,
        ack_set,
        is_problem=(not frames or not frames_ok),
        source="system",
        code="FRAMES_MISSING",
        message=msg,
        severity="warning",
    )

    # 3. Print Agent & Printer status check
    agents = db.query(PrintAgent).filter(PrintAgent.is_active.is_(True)).all()
    if not agents:
        resolve_errors(db, source="agent", code="AGENT_OFFLINE")
        resolve_errors(db, source="printer")
        ack_set.discard("AGENT_OFFLINE")
        for pc in ("PRINTER_DISCONNECTED", "PRINTER_OFFLINE", "PRINTER_ERROR"):
            ack_set.discard(pc)
        _sync_health_error(
            db,
            ack_set,
            is_problem=True,
            source="agent",
            code="AGENT_MISSING",
            message="등록된 Print Agent가 없습니다. 인화 PC에서 Print Agent를 등록 및 실행하세요.",
            severity="warning",
        )
    else:
        _sync_health_error(
            db,
            ack_set,
            is_problem=False,
            source="agent",
            code="AGENT_MISSING",
            message="",
        )
        online_agents = []
        for a in agents:
            ls = a.last_seen_at.replace(tzinfo=timezone.utc) if a.last_seen_at and a.last_seen_at.tzinfo is None else a.last_seen_at
            if ls and (now - ls) <= timedelta(seconds=20):
                online_agents.append(a)
        if not online_agents:
            _sync_health_error(
                db,
                ack_set,
                is_problem=True,
                source="agent",
                code="AGENT_OFFLINE",
                message="등록된 Print Agent가 오프라인 상태입니다. 인화 PC의 Print Agent 실행 상태를 확인하세요.",
                severity="warning",
            )
        else:
            _sync_health_error(db, ack_set, is_problem=False, source="agent", code="AGENT_OFFLINE", message="")
            if any(a.printer_status in ("connected", "printing") for a in online_agents):
                resolve_errors(db, source="printer")
                for pc in ("PRINTER_DISCONNECTED", "PRINTER_OFFLINE", "PRINTER_ERROR"):
                    ack_set.discard(pc)
            else:
                bad_agent = next((a for a in online_agents if a.printer_status in ("disconnected", "offline", "error")), None)
                if bad_agent:
                    pcode = f"PRINTER_{bad_agent.printer_status.upper()}"
                    _sync_health_error(
                        db,
                        ack_set,
                        is_problem=True,
                        source="printer",
                        code=pcode,
                        message=f"프린터 상태 이상: {bad_agent.printer_status} ({bad_agent.selected_printer or '미선택'})",
                        severity="warning" if bad_agent.printer_status == "disconnected" else "error",
                    )

    # 4. Print job errors check
    failed_orders = db.query(PrintOrder).filter(PrintOrder.status.in_(["failed", "needs_check"])).count()
    _sync_health_error(
        db,
        ack_set,
        is_problem=failed_orders > 0,
        source="print",
        code="PRINT_ORDER_FAILED",
        message=f"확인 또는 재인화가 필요한 주문이 {failed_orders}건 있습니다.",
        severity="error",
    )

    # 5. Inventory (paper & cartridge) low/exhausted check
    try:
        inv = get_inventory_summary(db)
        paper_low = inv["warning_level"] in ("exhausted", "limited", "critical", "low")
        if inv["available_for_new"] <= 0:
            paper_msg = "인화지가 모두 소진되었습니다! 재고 관리에서 인화지를 추가 입고하세요."
        else:
            paper_msg = (
                f"인화지 잔여 부족 경고: 신규 신청 가능 {inv['available_for_new']}매"
                f" (실재고 {inv['actual_remaining']}매)"
            )
        _sync_health_error(
            db,
            ack_set,
            is_problem=paper_low,
            source="inventory",
            code="PAPER_LOW",
            message=paper_msg,
            severity="warning" if inv["warning_level"] == "low" else "error",
        )

        cart_rem = int(inv.get("cartridge_remaining_est", 0))
        _sync_health_error(
            db,
            ack_set,
            is_problem=cart_rem <= 10,
            source="inventory",
            code="CARTRIDGE_LOW",
            message=(
                "카트리지 예상 잔여량이 소진되었습니다! 카트리지를 교체하세요."
                if cart_rem <= 0
                else f"카트리지 잔여 부족 경고: 예상 잔여 {cart_rem}매"
            ),
            severity="error" if cart_rem <= 0 else "warning",
        )
    except Exception:
        pass

    # 6. Kiosk (/photo) & Display (/display) connection check
    try:
        kiosk_devices = get_connected_devices("kiosk")
        _sync_health_error(
            db,
            ack_set,
            is_problem=not any(d.get("is_online") for d in kiosk_devices),
            source="kiosk",
            code="KIOSK_OFFLINE",
            message="촬영 키오스크(/photo)가 연결되어 있지 않거나 연결이 끊겼습니다.",
            severity="warning",
        )

        display_devices = get_connected_devices("display")
        _sync_health_error(
            db,
            ack_set,
            is_problem=not any(d.get("is_online") for d in display_devices),
            source="display",
            code="DISPLAY_OFFLINE",
            message="인화 전광판(/display)이 연결되어 있지 않거나 연결이 끊겼습니다.",
            severity="warning",
        )
    except Exception:
        pass

    # 7. Admin inquiry notification email check (at least 1 required)
    try:
        raw_notify = get_setting(db, "admin_notify_emails", []) or []
        valid_notify = [str(x).strip() for x in raw_notify if str(x).strip() and "@" in str(x)]
        _sync_health_error(
            db,
            ack_set,
            is_problem=not valid_notify,
            source="email",
            code="ADMIN_NOTIFY_EMAIL_MISSING",
            message="관리자 알림 받을 이메일이 설정되지 않았습니다. 문의 내역 → 이메일 · 알림 설정에서 최소 1개를 등록하세요.",
            severity="warning",
        )
    except Exception:
        pass

    # 8. Individual .env / runtime configuration checks
    try:
        cfg = get_all_settings(db)
        resolve_errors(db, source="env", code="ENV_UNCONFIGURED")
        ack_set.discard("ENV_UNCONFIGURED")

        smtp_user = str(cfg.get("smtp_user") or settings.SMTP_USER or "").strip()
        smtp_pw = str(cfg.get("smtp_password") or settings.SMTP_PASSWORD or "").strip()
        smtp_host = str(cfg.get("smtp_host") or settings.SMTP_HOST or "").strip()
        smtp_from = str(cfg.get("smtp_from_name") or settings.SMTP_FROM_NAME or "").strip()
        secret_key = (settings.SECRET_KEY or "").strip()
        display_token = str(cfg.get("display_device_token") or settings.DISPLAY_DEVICE_TOKEN or "").strip()
        base_url = str(cfg.get("public_base_url") or settings.BASE_URL or "").strip()
        cors_origins = (settings.CORS_ORIGINS or "").strip()

        env_checks = [
            (
                "ENV_SMTP_USER",
                not smtp_user,
                ".env / 설정의 SMTP_USER(발신 이메일 계정)가 비어 있습니다.",
            ),
            (
                "ENV_SMTP_PASSWORD",
                not smtp_pw,
                ".env / 설정의 SMTP_PASSWORD(앱 비밀번호)가 비어 있습니다.",
            ),
            (
                "ENV_SMTP_HOST",
                not smtp_host,
                ".env / 설정의 SMTP_HOST가 비어 있습니다.",
            ),
            (
                "ENV_SMTP_FROM_NAME",
                not smtp_from,
                ".env / 설정의 SMTP_FROM_NAME(발신자 이름)이 비어 있습니다.",
            ),
            (
                "ENV_SECRET_KEY",
                not secret_key or secret_key == "dev-only-change-this-secret-key-in-production-min-32-chars" or len(secret_key) < 32,
                ".env의 SECRET_KEY가 개발용 기본값이거나 32자 미만입니다.",
            ),
            (
                "ENV_DISPLAY_DEVICE_TOKEN",
                not display_token or display_token == "dev-display-token-change-in-prod",
                "전광판 보안 토큰(DISPLAY_DEVICE_TOKEN)이 기본값입니다.",
            ),
            (
                "ENV_BASE_URL",
                not base_url or not base_url.startswith(("http://", "https://")),
                ".env / 설정의 BASE_URL(서비스 주소)이 올바르게 설정되지 않았습니다.",
            ),
            (
                "ENV_CORS_ORIGINS",
                not cors_origins,
                ".env의 CORS_ORIGINS가 비어 있습니다.",
            ),
        ]

        for code, is_bad, msg_text in env_checks:
            _sync_health_error(
                db,
                ack_set,
                is_problem=is_bad,
                source="env",
                code=code,
                message=msg_text,
                severity="warning",
            )
    except Exception:
        pass

    if db.new or db.dirty or db.deleted:
        db.commit()
