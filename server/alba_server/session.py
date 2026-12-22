"""Session control: reloading the interface, logging out, restarting and shutting down.

The session script (alba-session) watches ~/.cache/alba/reload:
  "interface" - restart the interface only (e.g. a new display scale)
  "services"  - restart the server and the interface, keeping open apps (after an update)
  "logout"    - end the session; the login screen comes back
"""

from __future__ import annotations

from .errors import bad_request, failed
from .http import route
from .paths import CACHE_DIR, run

RELOAD_FILE = CACHE_DIR / "reload"


def request_reload(kind: str) -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    RELOAD_FILE.write_text(kind)


@route("POST", "/api/reload")
def reload(_query, body):
    request_reload("services" if body.get("after_update") else "interface")
    return {"ok": True}


@route("POST", "/api/power")
def power(_query, body):
    action = body.get("action")
    if action == "logout":
        request_reload("logout")
        return {"ok": True}
    if action not in ("shutdown", "restart"):
        raise bad_request("unknown_action", action=action)
    code, _, err = run("systemctl", "poweroff" if action == "shutdown" else "reboot")
    if code != 0:
        raise failed("power_failed", err.strip())
    return {"ok": True}
