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
    "capture_shot_count": 6,  # total shots per session before selecting 4
    "max_retakes": 0,  # 0 = no retake by default
    "auto_return_seconds": 25,
    "idle_timeout_seconds": 100,  # 0 = disabled
    "student_id_regex": r"^\d{4,6}$",
    "student_id_hint": "예: 10305 (학년·반·번호)",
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
    "pending_sheets_warning_threshold": 30,
    # 개인정보 설정
    "privacy_notice": "수집된 이름·학번·전화번호 및 촬영 사진은 인화물 본인 확인, 미수령·인화 오류 안내 및 전용 웹(/share)을 통한 본인 완성본 사진 조회·다운로드 목적으로만 사용되며 보관 기간 종료 후 지체 없이 파기됩니다.",
    "consent_version": "2026.1",
    "retention_days": 16,
    "reauth_ttl_seconds": 60,
    # 시스템 설정
    "poll_queue_ms": 1000,
    "poll_dashboard_ms": 1000,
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
