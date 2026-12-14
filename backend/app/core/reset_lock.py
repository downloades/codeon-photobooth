from __future__ import annotations

from threading import Lock

_lock = Lock()
_resetting = False


def is_db_resetting() -> bool:
    with _lock:
        return _resetting


def set_db_resetting(active: bool) -> None:
    global _resetting
    with _lock:
        _resetting = active
