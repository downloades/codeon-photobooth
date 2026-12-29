from __future__ import annotations

import json
from typing import Any, Dict

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.models import SystemSetting

DEFAULT_SYSTEM_SETTINGS: Dict[str, Any] = {
    # 행사 설정
    "event_name": "2026 동아리 발표회",
    "club_name": "코드온",
    "school_name": "치동고등학교",
    "site_tab_title": "코드온 포토부스 | CODEON PHOTOBOOTH",
    "brand_en_name": "CODEON PHOTOBOOTH",
    "brand_ko_title": "",
    "event_date": "2026-12-24",
    "user_notice": "실물 티켓 앞면의 QR 코드를 스캔하거나 촬영 코드를 입력해 주세요.",
    "claim_notice": "사진 수령 시 티켓 뒷면의 관리번호를 운영진에게 보여주세요.",
    # 촬영 설정
    "operation_status": "accepting",  # accepting | paused | closed
    "auto_close_time": "",  # HH:MM (KST), empty = disabled
    "auto_close_action": "closed",  # closed | paused
    "countdown_seconds": 3,
    "shot_interval_seconds": 5,
    "sound_enabled": True,
    "capture_orientation": "portrait",  # auto | portrait | landscape
    "default_camera_facing": "user",  # user | environment
    "mirror_preview": True,
    "capture_shot_count": 4,  # total shots per session (must be a multiple of 4)
    "max_retakes": 0,  # 0 = no retake by default
    "auto_return_seconds": 25,
    "idle_timeout_seconds": 100,  # 0 = disabled
    "student_id_regex": r"^\d{5}$",
    "student_id_hint": "예: 10305 (5자리 숫자)",
    # 인화 설정
    "default_print_copies": 1,
    "max_print_copies": 10,
    "cost_per_sheet": 387,
    "auto_print_enabled": True,
    "auto_confirm_print": True,
    "estimated_seconds_per_sheet": 41,
    "print_orientation": "portrait",
    "print_offset_x_mm": 0.0,
    "print_offset_y_mm": 0.0,
    "mock_print_mode": False,
    "auto_pause_on_printer_error": True,
    "print_queue_auto_paused_paper": False,
    "pending_sheets_warning_threshold": 5,
    # 개인정보 설정
    "privacy_notice": "수집된 이름·학번·전화번호 및 촬영 사진은 인화물 본인 확인, 미수령·인화 오류 안내 및 전용 웹(/share)을 통한 본인 완성본 사진 조회·다운로드 목적으로만 사용되며 보관 기간 종료 후 지체 없이 파기됩니다.",
    "consent_version": "2026.1",
    "retention_days": 16,
    "reauth_ttl_seconds": 60,
    # /share 문의·소통 창구 설정
    "share_enabled": False,
    "share_contact_notice": "사진 조회가 안 되거나 오류가 있으면 아래 창구로 문의해 주세요.",
    "share_contact_channels": [],
    # 이메일(Gmail SMTP) 알림 설정
    "public_base_url": get_settings().BASE_URL,
    "smtp_host": get_settings().SMTP_HOST,
    "smtp_port": get_settings().SMTP_PORT,
    "smtp_user": get_settings().SMTP_USER,
    "smtp_password": get_settings().SMTP_PASSWORD,
    "smtp_from_name": get_settings().SMTP_FROM_NAME,
    "admin_notify_emails": [],
    "inquiry_admin_email_subject": "[{club_name} 관리자] {kind_tag} 도착 ({inquiry_no} · {student_id} {student_name})",
    "inquiry_admin_email_body": (
        "[{kind_tag} 알림]\n\n"
        "문의 번호: {inquiry_no}\n"
        "문의 유형: {category_label}\n"
        "작성자: {student_name} ({student_id})\n"
        "학생 이메일: {student_email}\n"
        "제목: {inquiry_title}\n\n"
        "[내용]\n"
        "{message_body}\n\n"
        "관리자 페이지에서 답변하기:\n"
        "{admin_url}"
    ),
    "inquiry_reply_email_subject": "[{club_name} 포토부스] {inquiry_no} 문의에 답변이 도착했습니다",
    "inquiry_reply_email_body": (
        "{student_name}님, 안녕하세요.\n"
        "{club_name} 포토부스 운영진입니다.\n\n"
        "접수해 주신 1:1 문의에 운영진 답변이 등록되어 안내드립니다.\n\n"
        "[문의 정보]\n"
        "- 문의 번호: {inquiry_no}\n"
        "- 문의 제목: {inquiry_title}\n\n"
        "[운영진 답변 내용]\n"
        "{reply_body}\n\n"
        "추가로 궁금한 점이나 해결되지 않은 부분이 있다면 아래 링크에 접속해 "
        "기존 문의 내역에서 추가 문의를 남겨주세요.\n"
        "(다른 기기에서도 이름·학번·전화번호로 내 문의를 다시 조회할 수 있습니다.)\n\n"
        "전체 대화 확인 및 추가 문의하기:\n"
        "{inquiry_url}"
    ),
    # 시스템 설정
    "poll_queue_ms": 1000,
    "poll_dashboard_ms": 2000,
    "poll_display_ms": 1000,
    "agent_poll_ms": 1000,
    "agent_heartbeat_ms": 5000,
    "display_device_token": get_settings().DISPLAY_DEVICE_TOKEN,
    "display_callout_seconds": 5,
    "display_ready_keep_minutes": 0,
    "display_hide_on_claim": True,
    "display_show_test_orders": True,
    "display_voice_name": "",
    "ticket_front_offsets": {
        "4": {"x": 0.0, "y": 0.0},
        "6": {"x": 0.0, "y": 0.0},
        "10": {"x": 0.0, "y": 0.0},
    },
    "agent_runtime_meta": {},
}


ALLOWED_CONTACT_CHANNEL_TYPES = {"instagram", "kakao", "class_info", "email", "phone", "link"}
_SAFE_URL_PREFIXES = ("https://", "http://", "mailto:", "tel:")


def sanitize_share_contact_url(raw: Any) -> str:
    url = str(raw or "").strip()[:500]
    if not url:
        return ""
    lower = url.lower()
    if any(lower.startswith(prefix) for prefix in _SAFE_URL_PREFIXES):
        return url
    return ""


def sanitize_share_contact_channels(raw: Any) -> list[Dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    cleaned: list[Dict[str, Any]] = []
    for idx, item in enumerate(raw[:20]):
        if not isinstance(item, dict):
            continue
        ch_type = str(item.get("type") or "link").strip().lower()
        if ch_type not in ALLOWED_CONTACT_CHANNEL_TYPES:
            ch_type = "link"
        ch_id = str(item.get("id") or f"ch_{idx + 1}").strip()[:64] or f"ch_{idx + 1}"
        label = str(item.get("label") or "").strip()[:40]
        value = str(item.get("value") or "").strip()[:120]
        url = sanitize_share_contact_url(item.get("url"))
        enabled = bool(item.get("enabled", True))
        cleaned.append(
            {
                "id": ch_id,
                "enabled": enabled,
                "type": ch_type,
                "label": label,
                "value": value,
                "url": url,
            }
        )
    return cleaned


def get_all_settings(db: Session) -> Dict[str, Any]:
    merged = dict(DEFAULT_SYSTEM_SETTINGS)
    rows = db.query(SystemSetting).all()
    for row in rows:
        try:
            merged[row.key] = json.loads(row.value_json)
        except Exception:
            pass
    return merged


def get_setting(db: Session, key: str, default: Any = None) -> Any:
    row = db.query(SystemSetting).filter(SystemSetting.key == key).first()
    if row:
        try:
            return json.loads(row.value_json)
        except Exception:
            return default
    return DEFAULT_SYSTEM_SETTINGS.get(key, default)


def set_settings(db: Session, updates: Dict[str, Any]) -> Dict[str, Any]:
    for k, v in updates.items():
        if k not in DEFAULT_SYSTEM_SETTINGS:
            continue
        encoded = json.dumps(v, ensure_ascii=False)
        row = db.query(SystemSetting).filter(SystemSetting.key == k).first()
        if row:
            row.value_json = encoded
        else:
            db.add(SystemSetting(key=k, value_json=encoded))
    db.flush()
    return get_all_settings(db)


def apply_auto_close_if_due(db: Session) -> str:
    import re
    from datetime import datetime, timedelta, timezone
    from zoneinfo import ZoneInfo

    op_status = str(get_setting(db, "operation_status", "accepting"))
    close_time = str(get_setting(db, "auto_close_time", "") or "").strip()
    if op_status != "accepting" or not re.match(r"^\d{2}:\d{2}$", close_time):
        return op_status

    try:
        kst = ZoneInfo("Asia/Seoul")
    except Exception:
        kst = timezone(timedelta(hours=9), name="KST")
    now_hhmm = datetime.now(kst).strftime("%H:%M")
    if now_hhmm >= close_time:
        target_action = str(get_setting(db, "auto_close_action", "closed"))
        if target_action not in ("closed", "paused"):
            target_action = "closed"
        set_settings(db, {"operation_status": target_action})
        db.commit()
        return target_action
    return op_status
