from __future__ import annotations

import logging
import re
import smtplib
from email.message import EmailMessage
from typing import Dict, Tuple

from app.core.config import get_settings
from app.core.database import SessionLocal
from app.services.audit_service import ensure_active_error, log_error, resolve_errors
from app.services.settings_service import DEFAULT_SYSTEM_SETTINGS, get_all_settings

logger = logging.getLogger(__name__)


def _render_email_template(raw_template: object, fallback: str, context: Dict[str, str]) -> str:
    tpl = str(raw_template or "").strip() or fallback
    return re.sub(r"\{([a-zA-Z0-9_]+)\}", lambda m: context.get(m.group(1), m.group(0)), tpl)


def _record_email_error(*, code: str, message: str, severity: str = "error", active_only: bool = False) -> None:
    try:
        with SessionLocal() as db:
            if active_only:
                ensure_active_error(db, source="email", code=code, message=message, severity=severity)
            else:
                log_error(db, source="email", code=code, message=message, severity=severity)
            db.commit()
    except Exception:
        pass


def _resolve_email_config_error() -> None:
    try:
        with SessionLocal() as db:
            resolve_errors(db, source="email", code="SMTP_NOT_CONFIGURED")
            db.commit()
    except Exception:
        pass


def send_inquiry_reply_email(
    *,
    to_email: str,
    student_name: str,
    inquiry_no: str,
    inquiry_title: str,
    reply_body: str,
    club_name: str = "코드온",
) -> Tuple[bool, str]:
    """Send an inquiry reply notification email via SMTP (e.g. Gmail).

    Reads SMTP settings from SystemSetting DB first, falling back to .env.
    Never raises so DB saves still succeed even if SMTP is unconfigured.
    """
    settings = get_settings()
    with SessionLocal() as db:
        cfg = get_all_settings(db)

    smtp_host = str(cfg.get("smtp_host") or settings.SMTP_HOST or "smtp.gmail.com").strip()
    try:
        smtp_port = int(cfg.get("smtp_port") or settings.SMTP_PORT or 587)
    except (TypeError, ValueError):
        smtp_port = 587
    smtp_user = str(cfg.get("smtp_user") or settings.SMTP_USER or "").strip()
    smtp_password = str(cfg.get("smtp_password") or settings.SMTP_PASSWORD or "").strip()
    from_name = str(cfg.get("smtp_from_name") or settings.SMTP_FROM_NAME or f"{club_name} 포토부스").strip()
    base_url = str(cfg.get("public_base_url") or settings.BASE_URL or "https://photo.cdoeroom.cloud").strip()

    if not smtp_user or not smtp_password:
        _record_email_error(
            code="SMTP_NOT_CONFIGURED",
            message="SMTP 계정 설정이 비어 있어 답변 알림 이메일을 발송하지 못했습니다.",
            severity="warning",
            active_only=True,
        )
        return False, "SMTP 미설정 (웹 문의함에서만 답변 저장됨)"

    target_email = (to_email or "").strip()
    if not target_email or "@" not in target_email:
        _record_email_error(
            code="EMAIL_INVALID_RECIPIENT",
            message=f"학생 답변 이메일 수신자 형식 오류: {target_email or '(빈 값)'} ({inquiry_no})",
            severity="warning",
        )
        return False, "수신자 이메일 형식 오류"

    inquiry_url = f"{base_url.rstrip('/')}/inquiry"
    reply_ctx = {
        "club_name": club_name,
        "inquiry_no": inquiry_no,
        "inquiry_title": inquiry_title,
        "student_name": student_name,
        "reply_body": reply_body,
        "inquiry_url": inquiry_url,
    }
    msg = EmailMessage()
    msg["Subject"] = _render_email_template(
        cfg.get("inquiry_reply_email_subject"),
        str(DEFAULT_SYSTEM_SETTINGS["inquiry_reply_email_subject"]),
        reply_ctx,
    )
    msg["From"] = f"{from_name} <{smtp_user}>"
    msg["To"] = target_email

    plain_text = _render_email_template(
        cfg.get("inquiry_reply_email_body"),
        str(DEFAULT_SYSTEM_SETTINGS["inquiry_reply_email_body"]),
        reply_ctx,
    )
    msg.set_content(plain_text)

    try:
        with smtplib.SMTP(smtp_host, smtp_port, timeout=10) as server:
            server.ehlo()
            server.starttls()
            server.ehlo()
            server.login(smtp_user, smtp_password)
            server.send_message(msg)
        _resolve_email_config_error()
        return True, "이메일 발송 완료"
    except Exception as exc:
        logger.warning("Failed to send inquiry reply email to %s: %s", target_email, exc)
        _record_email_error(
            code="SMTP_SEND_FAILED",
            message=f"학생 답변 이메일 발송 실패 ({target_email}, {inquiry_no}): {exc}",
            severity="error",
        )
        return False, f"이메일 발송 실패 ({exc})"


def send_admin_inquiry_alert_email(
    *,
    inquiry_no: str,
    category_label: str,
    student_name: str,
    student_id: str,
    student_email: str,
    inquiry_title: str,
    message_body: str,
    is_followup: bool = False,
    club_name: str = "코드온",
) -> Tuple[int, str]:
    """Send new/follow-up inquiry notification to configured admin_notify_emails (max 2)."""
    settings = get_settings()
    with SessionLocal() as db:
        cfg = get_all_settings(db)

    raw_targets = cfg.get("admin_notify_emails") or []
    targets = [str(x).strip() for x in raw_targets[:2] if str(x).strip() and "@" in str(x)]
    if not targets:
        return 0, "관리자 알림 이메일 미설정"

    smtp_host = str(cfg.get("smtp_host") or settings.SMTP_HOST or "smtp.gmail.com").strip()
    try:
        smtp_port = int(cfg.get("smtp_port") or settings.SMTP_PORT or 587)
    except (TypeError, ValueError):
        smtp_port = 587
    smtp_user = str(cfg.get("smtp_user") or settings.SMTP_USER or "").strip()
    smtp_password = str(cfg.get("smtp_password") or settings.SMTP_PASSWORD or "").strip()
    from_name = str(cfg.get("smtp_from_name") or settings.SMTP_FROM_NAME or f"{club_name} 포토부스").strip()
    base_url = str(cfg.get("public_base_url") or settings.BASE_URL or "https://photo.cdoeroom.cloud").strip()

    if not smtp_user or not smtp_password:
        _record_email_error(
            code="SMTP_NOT_CONFIGURED",
            message="SMTP 계정 설정이 비어 있어 관리자 알림 이메일을 발송하지 못했습니다.",
            severity="warning",
            active_only=True,
        )
        return 0, "SMTP 미설정"

    admin_url = f"{base_url.rstrip('/')}/admin"
    kind_tag = "추가 문의" if is_followup else "새 1:1 문의"
    admin_ctx = {
        "club_name": club_name,
        "kind_tag": kind_tag,
        "inquiry_no": inquiry_no,
        "category_label": category_label,
        "student_name": student_name,
        "student_id": student_id,
        "student_email": student_email,
        "inquiry_title": inquiry_title,
        "message_body": message_body,
        "admin_url": admin_url,
    }
    admin_subject = _render_email_template(
        cfg.get("inquiry_admin_email_subject"),
        str(DEFAULT_SYSTEM_SETTINGS["inquiry_admin_email_subject"]),
        admin_ctx,
    )
    admin_body = _render_email_template(
        cfg.get("inquiry_admin_email_body"),
        str(DEFAULT_SYSTEM_SETTINGS["inquiry_admin_email_body"]),
        admin_ctx,
    )

    sent_cnt = 0
    try:
        with smtplib.SMTP(smtp_host, smtp_port, timeout=10) as server:
            server.ehlo()
            server.starttls()
            server.ehlo()
            server.login(smtp_user, smtp_password)
            for to_addr in targets:
                msg = EmailMessage()
                msg["Subject"] = admin_subject
                msg["From"] = f"{from_name} <{smtp_user}>"
                msg["To"] = to_addr
                msg.set_content(admin_body)
                server.send_message(msg)
                sent_cnt += 1
        _resolve_email_config_error()
        return sent_cnt, "관리자 알림 메일 발송 완료"
    except Exception as exc:
        logger.warning("Failed to send admin inquiry alert email: %s", exc)
        _record_email_error(
            code="SMTP_SEND_FAILED",
            message=f"관리자 알림 이메일 발송 실패 ({inquiry_no}): {exc}",
            severity="error",
        )
        return sent_cnt, f"관리자 알림 발송 실패 ({exc})"
