"""User accounts: list, create, password, name, administrator, remove, and the login screen.

Changes go through the privileged helper, which checks the caller's password itself (as root),
so no program can change accounts just because sudo lets it run the helper.
"""

from __future__ import annotations

import grp
import os
import pty
import pwd
import re
import select
import time
from pathlib import Path

from . import admin
from .errors import ApiError, bad_request, forbidden
from .http import route
from .paths import STATE_DIR
from .runtime import RUNTIME

AUTOLOGIN_FILE = STATE_DIR / "autologin"
GREETER_ENABLED = STATE_DIR / "greeter-enabled"
GREETER_REQUESTED = STATE_DIR / "greeter-requested"
GETTY_AUTOLOGIN = Path("/etc/systemd/system/getty@tty1.service.d/autologin.conf")
ACTIONS = ("create", "password", "name", "admin", "remove", "autologin", "greeter")


def autologin_user() -> str:
    try:
        return AUTOLOGIN_FILE.read_text().strip()
    except OSError:
        pass
    try:  # without the login screen: automatic login on tty1
        match = re.search(r"--autologin (\S+)", GETTY_AUTOLOGIN.read_text())
        return match.group(1) if match else ""
    except OSError:
        return ""


def accounts() -> list[dict]:
    try:
        admins = set(grp.getgrnam("wheel").gr_mem)
    except KeyError:
        admins = set()
    me = pwd.getpwuid(os.getuid()).pw_name
    auto = autologin_user()
    result = []
    for p in pwd.getpwall():
        if 1000 <= p.pw_uid < 60000 and not p.pw_shell.endswith(("nologin", "false")):
            result.append({"login": p.pw_name, "name": (p.pw_gecos or "").split(",")[0].strip() or p.pw_name,
                           "admin": p.pw_name in admins, "me": p.pw_name == me, "autologin": p.pw_name == auto})
    return sorted(result, key=lambda a: (not a["me"], a["name"].lower()))


@route("GET", "/api/accounts")
def list_accounts(_query, _body):
    found = accounts()
    me = next((a for a in found if a["me"]), None)
    return {"accounts": found, "is_admin": bool(me and me["admin"]),
            "greeter_enabled": GREETER_ENABLED.exists(),
            "greeter_requested": GREETER_REQUESTED.exists() or GREETER_ENABLED.exists()}


def _change_own_password(current: str, new: str) -> None:
    """A standard (non-admin) account changes its own password through passwd, which asks for the current one."""
    pid, fd = pty.fork()
    if pid == 0:
        os.environ["LC_ALL"] = "C"
        os.execvp("passwd", ["passwd"])
    output = b""
    answers = [current, new, new]
    deadline = time.time() + 20
    try:
        while time.time() < deadline:
            ready, _, _ = select.select([fd], [], [], 0.5)
            if not ready:
                continue
            try:
                chunk = os.read(fd, 1024)
            except OSError:
                break
            if not chunk:
                break
            output += chunk
            if output.rstrip().lower().endswith(b"password:") and answers:
                os.write(fd, (answers.pop(0) + "\n").encode())
                output = b""
    finally:
        _, status = os.waitpid(pid, 0)
    if os.waitstatus_to_exitcode(status) != 0:
        lines = output.decode(errors="replace").strip().splitlines()
        raise bad_request("password_change_failed", lines[-1] if lines else "")


@route("POST", "/api/accounts")
def account_action(_query, body):
    action = str(body.get("action", ""))
    login = str(body.get("login", ""))
    current = str(body.get("current_password", ""))
    new = str(body.get("new_password", ""))
    if action not in ACTIONS:
        raise bad_request("unknown_action", action=action)
    if "\n" in current or "\n" in new:
        raise bad_request("password_has_newline")
    if RUNTIME.live:
        raise forbidden("install_first")
    me = next((a for a in accounts() if a["me"]), None)
    if action == "password" and me and login == me["login"] and not me["admin"]:
        _change_own_password(current, new)
        return {"ok": True}
    if not (me and me["admin"]):
        raise forbidden("admin_required")
    extra: list[str] = []
    if action == "create":
        extra = [str(body.get("name", "")).strip(), "1" if body.get("admin") else "0"]
    elif action == "name":
        extra = [str(body.get("name", "")).strip()]
    elif action == "admin":
        extra = ["1" if body.get("admin") else "0"]
    elif action == "remove":
        extra = ["1" if body.get("delete_files") else "0"]
    elif action == "greeter":
        extra = ["1" if body.get("enabled") else "0"]
    try:
        admin.run("account", action, login, *extra, stdin=f"{current}\n{new}\n", timeout=60)
    except ApiError as e:
        if e.code == "admin_failed" and "unknown" in e.message:
            raise ApiError(400, "update_alba_first") from e
        raise
    return {"ok": True}
