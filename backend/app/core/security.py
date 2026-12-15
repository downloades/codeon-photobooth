from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import time
from collections import defaultdict, deque
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock
from typing import Deque, Dict, Optional, Tuple

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import HTTPException, status

_ph = PasswordHasher(time_cost=2, memory_cost=65536, parallelism=2)

# Unambiguous uppercase alphanumeric set (excludes 0, O, 1, I, L)
CAPTURE_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
CAPTURE_CODE_RE = re.compile(r"^[A-Z0-9]{4}-[A-Z0-9]{4}$")
MGMT_NO_RE = re.compile(r"^TK-\d{4,6}$")
QUEUE_NO_RE = re.compile(r"^\d{3,4}번?$")


def iso_utc(dt: Optional[datetime]) -> Optional[str]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def hash_password(password: str) -> str:
    return _ph.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    try:
        return _ph.verify(password_hash, password)
    except VerifyMismatchError:
        return False


def generate_secure_token(nbytes: int = 32) -> str:
    return secrets.token_urlsafe(nbytes)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def constant_time_equals(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


def generate_capture_code() -> str:
    part1 = "".join(secrets.choice(CAPTURE_CODE_ALPHABET) for _ in range(4))
    part2 = "".join(secrets.choice(CAPTURE_CODE_ALPHABET) for _ in range(4))
    return f"{part1}-{part2}"


def normalize_capture_code(raw: str) -> str:
    cleaned = re.sub(r"[\s\-_]+", "", raw.strip().upper())
    if len(cleaned) == 8:
        return f"{cleaned[:4]}-{cleaned[4:]}"
    return raw.strip().upper()


def is_valid_capture_code_format(code: str) -> bool:
    return bool(CAPTURE_CODE_RE.match(code))


def mask_name(name: str | None) -> str:
    if not name:
        return "-"
    s = name.strip()
    if len(s) <= 1:
        return s
    if len(s) == 2:
        return s[0] + "○"
    return s[0] + "○" * (len(s) - 1)


def mask_student_id(student_id: str | None) -> str:
    if not student_id:
        return "-"
    s = student_id.strip()
    if len(s) <= 2:
        return "*" * len(s)
    return s[:2] + "*" * (len(s) - 2)


def mask_phone(phone: str | None) -> str:
    if not phone:
        return "-"
    digits = re.sub(r"\D", "", phone)
    if len(digits) == 11:
        return f"{digits[:3]}-****-{digits[7:]}"
    if len(digits) == 10:
        return f"{digits[:3]}-***-{digits[6:]}"
    if len(digits) >= 4:
        return "***-" + digits[-4:]
    return "****"


def format_phone(phone: str) -> str:
    digits = re.sub(r"\D", "", phone)
    if len(digits) == 11:
        return f"{digits[:3]}-{digits[3:7]}-{digits[7:]}"
    if len(digits) == 10:
        return f"{digits[:3]}-{digits[3:6]}-{digits[6:]}"
    return phone.strip()


def safe_join(base_dir: Path, *parts: str) -> Path:
    base = base_dir.resolve()
    target = (base.joinpath(*parts)).resolve()
    if target != base and base not in target.parents:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="잘못된 파일 경로입니다.")
    return target


class InMemoryRateLimiter:
    def __init__(self) -> None:
        self._buckets: Dict[str, Deque[float]] = defaultdict(deque)
        self._lock = Lock()

    def check(self, key: str, limit: int, window_seconds: int) -> Tuple[bool, int]:
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            q = self._buckets[key]
            while q and q[0] < cutoff:
                q.popleft()
            if len(q) >= limit:
                retry_after = max(1, int(q[0] + window_seconds - now))
                return False, retry_after
            q.append(now)
            return True, 0


rate_limiter = InMemoryRateLimiter()
