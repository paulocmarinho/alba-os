"""Event bus between the parts of the interface.

The menu bar, the dock, the panels and every app are separate web pages. They talk through
here: whoever publishes an event (settings changed, music playing, open something…) makes all
the others receive it. Events are JSON objects with a ``type`` field.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

from .http import WebSocket, route, socket

_listeners: set[WebSocket] = set()
_loop: asyncio.AbstractEventLoop | None = None


def attach_loop(loop: asyncio.AbstractEventLoop) -> None:
    global _loop
    _loop = loop


async def publish_async(event: dict[str, Any], source: WebSocket | None = None) -> None:
    text = json.dumps(event, ensure_ascii=False)
    for listener in list(_listeners):
        if listener is not source and listener.open:
            await listener.send(text)


def publish(event: dict[str, Any]) -> None:
    """Publish from a normal route handler (which runs in a worker thread)."""
    if _loop is not None:
        asyncio.run_coroutine_threadsafe(publish_async(event), _loop)


@socket("/ws/events")
async def events_socket(ws: WebSocket) -> None:
    _listeners.add(ws)
    try:
        while (text := await ws.receive()) is not None:
            try:
                event = json.loads(text)
            except ValueError:
                continue
            if isinstance(event, dict):
                await publish_async(event, source=ws)
    finally:
        _listeners.discard(ws)


@route("POST", "/api/event")
def post_event(_query, body):
    """Publish an event from outside the interface (e.g. the alba-send command)."""
    body = body if isinstance(body, dict) else {}
    if body.get("type") == "notify":  # e.g. alba-screenshot
        from . import notifications
        notifications.notify(str(body.get("app", "")), str(body.get("title", "")), str(body.get("text", "")),
                             body.get("open"), body.get("key"), body.get("params"))
        return {"ok": True}
    publish(body)
    return {"ok": True}
