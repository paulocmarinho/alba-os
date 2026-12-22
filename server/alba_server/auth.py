"""Password checks for the current user (lock screen, and before sensitive actions)."""

from __future__ import annotations

import os
import pwd

from .errors import ApiError, forbidden
from .http import route
from .runtime import RUNTIME

try:
    from . import pam
except OSError:  # libpam missing (should not happen on Alba)
    pam = None


def current_user() -> str:
    return pwd.getpwuid(os.getuid()).pw_name


def check_password(password: str) -> bool:
    if RUNTIME.live:
        return True
    if pam is None:
        raise ApiError(500, "pam_unavailable")
    return bool(pam.authenticate(current_user(), password))


def require_password(password: str) -> None:
    if not check_password(password):
        raise forbidden("wrong_password")


@route("POST", "/api/auth")
def authenticate(_query, body):
    return {"ok": check_password(str(body.get("password", "")))}
