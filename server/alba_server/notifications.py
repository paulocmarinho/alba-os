"""Notification history (notification centre) and Do Not Disturb.

A notification may carry an i18n ``key`` and ``params`` instead of (or as well as) ready-made
``title``/``text``; the interface prefers the key, so it shows in the user's language.
"""

from __future__ import annotations

import json
import threading
import time

from . import events
from .errors import bad_request
from .http import route
from .paths import CACHE_DIR

STATE_FILE = CACHE_DIR / "notifications.json"
LIMIT = 60
_lock = threading.Lock()
_state: dict = {"items": [], "do_not_disturb": False, "next_id": 1}


def _load() -> None:
    try:
        data = json.loads(STATE_FILE.read_text("utf-8"))
        _state.update({k: data[k] for k in ("items", "do_not_disturb", "next_id") if k in data})
    except (OSError, ValueError):
        pass


def _save() -> None:
    try:
        STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        STATE_FILE.write_text(json.dumps(_state, ensure_ascii=False), "utf-8")
    except OSError:
        pass


_load()


def listing() -> dict:
    with _lock:
        return {"items": list(_state["items"]), "do_not_disturb": _state["do_not_disturb"],
                "unread": sum(1 for n in _state["items"] if not n.get("read"))}


def notify(app: str, title: str, text: str, open_target: dict | None = None, key: str | None = None,
           params: dict | None = None) -> dict:
    """Store a notification and tell the interface (which shows a banner unless Do Not Disturb)."""
    with _lock:
        item = {"id": _state["next_id"], "app": (app or "")[:60], "title": (title or "")[:160],
                "text": (text or "")[:400], "key": key, "params": params if isinstance(params, dict) else None,
                "open": open_target if isinstance(open_target, dict) else None, "time": int(time.time()),
                "read": False}
        _state["next_id"] += 1
        _state["items"] = [item, *_state["items"]][:LIMIT]
        _save()
        show = not _state["do_not_disturb"]
    events.publish({"type": "notification", "notification": item, "show": show, "unread": listing()["unread"]})
    return item


@route("GET", "/api/notifications")
def get_notifications(_query, _body):
    return listing()


@route("POST", "/api/notifications")
def post_notification(_query, body):
    return notify(str(body.get("app", "")), str(body.get("title", "")), str(body.get("text", "")), body.get("open"),
                  body.get("key"), body.get("params"))


@route("POST", "/api/notifications/action")
def notification_action(_query, body):
    action = body.get("action")
    with _lock:
        if action == "mark_read":
            for n in _state["items"]:
                n["read"] = True
        elif action == "delete":
            target = body.get("id")
            _state["items"] = [] if target is None else [n for n in _state["items"] if n["id"] != int(target)]
        elif action == "do_not_disturb":
            _state["do_not_disturb"] = bool(body.get("enabled"))
        else:
            raise bad_request("unknown_action", action=action)
        _save()
    state = listing()
    events.publish({"type": "notifications", **state})
    return state
