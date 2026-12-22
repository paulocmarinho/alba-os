"""Sound volume through PipeWire (wpctl)."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import time

from .http import route
from .paths import run
from .runtime import RUNTIME

SINK = "@DEFAULT_AUDIO_SINK@"
_last_beep = [0.0]


def status() -> dict:
    code, out, _ = run("wpctl", "get-volume", SINK)
    if code != 0:
        return {"available": False, "volume": 0, "muted": False, "has_device": False}
    match = re.search(r"([\d.]+)", out)
    # Without a sound card (e.g. Hyper-V) PipeWire creates a dummy output (auto_null): the volume
    # changes but nothing plays. The interface says so instead of pretending it works.
    _code, info, _ = run("wpctl", "inspect", SINK)
    return {"available": True, "volume": round(float(match.group(1)) * 100) if match else 0, "muted": "MUTED" in out,
            "has_device": "auto_null" not in info and "Dummy" not in info}


def _beep() -> None:
    """Short confirmation sound when the volume changes (like macOS)."""
    now = time.monotonic()
    if now - _last_beep[0] < 0.25:
        return
    _last_beep[0] = now
    sound = os.path.join(RUNTIME.web_root, "sounds", "volume.wav")
    player = shutil.which("pw-play")
    if player and os.path.exists(sound):
        subprocess.Popen([player, sound], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         start_new_session=True)


@route("GET", "/api/audio")
def get_audio(_query, _body):
    return status()


@route("POST", "/api/audio")
def set_audio(_query, body):
    if "volume" in body:
        volume = max(0, min(100, int(body["volume"])))
        run("wpctl", "set-volume", SINK, f"{volume / 100:.2f}")
        if body.get("beep"):
            _beep()
    if "muted" in body:
        run("wpctl", "set-mute", SINK, "1" if body["muted"] else "0")
    return status()
