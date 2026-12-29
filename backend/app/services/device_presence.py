from __future__ import annotations

import time
from datetime import datetime, timezone
from threading import Lock
from typing import Any, Dict, List, Optional

from fastapi import Request

from app.core.security import iso_utc

_LOCK = Lock()
# Keyed by (device_type, device_key)
_DEVICES: Dict[str, Dict[str, Any]] = {}
_ONLINE_TTL_SECONDS = 12.0
_RETAIN_SECONDS = 1800.0  # keep recently disconnected devices for 30 minutes


def _extract_ips(request: Request) -> tuple[str, str]:
    cf_ip = (request.headers.get("cf-connecting-ip") or "").strip()
    xff = (request.headers.get("x-forwarded-for") or "").strip()
    x_real = (request.headers.get("x-real-ip") or "").strip()
    socket_ip = request.client.host if request.client else ""
    xff_first = xff.split(",")[0].strip() if xff else ""
    public_ip = cf_ip or xff_first or x_real or socket_ip or "-"
    internal_ip = x_real or socket_ip or "-"
    return public_ip, internal_ip


def _summarize_user_agent(ua: str) -> str:
    raw = (ua or "").strip()
    if not raw:
        return "-"
    os_name = "기타 OS"
    if "Windows" in raw:
        os_name = "Windows"
    elif "Android" in raw:
        os_name = "Android"
    elif "iPhone" in raw or "iPad" in raw:
        os_name = "iPad/iOS"
    elif "Mac OS" in raw or "Macintosh" in raw:
        os_name = "macOS"
    elif "Linux" in raw:
        os_name = "Linux"

    browser = "브라우저"
    if "Edg/" in raw:
        browser = "Edge"
    elif "Chrome/" in raw:
        browser = "Chrome"
    elif "Safari/" in raw:
        browser = "Safari"
    elif "Firefox/" in raw:
        browser = "Firefox"
    return f"{os_name} · {browser}"


def record_device_presence(
    device_type: str,
    request: Request,
    *,
    step: Optional[str] = None,
) -> None:
    now_ts = time.time()
    now_dt = datetime.now(timezone.utc)
    public_ip, internal_ip = _extract_ips(request)
    ua = request.headers.get("user-agent") or ""
    client_uuid = (request.headers.get("x-client-uuid") or "").strip()
    device_id = client_uuid if client_uuid and client_uuid != "unknown" else f"{public_ip}:{_summarize_user_agent(ua)}"
    key = f"{device_type}:{device_id}"

    with _LOCK:
        # Prune stale records older than 30 min
        stale_keys = [k for k, v in _DEVICES.items() if now_ts - v["last_seen_ts"] > _RETAIN_SECONDS]
        for sk in stale_keys:
            _DEVICES.pop(sk, None)

        existing = _DEVICES.get(key)
        if existing and (now_ts - existing["last_seen_ts"]) <= 20.0:
            connected_at_ts = existing["connected_at_ts"]
            connected_at_dt = existing["connected_at_dt"]
        else:
            connected_at_ts = now_ts
            connected_at_dt = now_dt

        _DEVICES[key] = {
            "device_type": device_type,
            "device_id": device_id,
            "ip": public_ip,
            "internal_ip": internal_ip,
            "device_label": _summarize_user_agent(ua),
            "step": step or (existing["step"] if existing else "-"),
            "connected_at_ts": connected_at_ts,
            "connected_at_dt": connected_at_dt,
            "last_seen_ts": now_ts,
            "last_seen_dt": now_dt,
        }


def get_connected_devices(device_type: Optional[str] = None) -> List[Dict[str, Any]]:
    now_ts = time.time()
    out: List[Dict[str, Any]] = []
    with _LOCK:
        for v in _DEVICES.values():
            if device_type and v["device_type"] != device_type:
                continue
            age = now_ts - v["last_seen_ts"]
            if age > _RETAIN_SECONDS:
                continue
            is_online = age <= _ONLINE_TTL_SECONDS
            uptime_sec = max(
                0,
                int((now_ts if is_online else v["last_seen_ts"]) - v["connected_at_ts"]),
            )
            out.append(
                {
                    "device_type": v["device_type"],
                    "device_id": v["device_id"],
                    "ip": v["ip"],
                    "internal_ip": v["internal_ip"],
                    "device_label": v["device_label"],
                    "step": v["step"],
                    "is_online": is_online,
                    "uptime_seconds": uptime_sec,
                    "connected_at": iso_utc(v["connected_at_dt"]),
                    "last_seen_at": iso_utc(v["last_seen_dt"]),
                }
            )
    out.sort(key=lambda x: (not x["is_online"], -x["uptime_seconds"]))
    return out
