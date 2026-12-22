"""User settings (~/.config/alba/settings.json): validated on every write."""

from __future__ import annotations

import json
import re
from typing import Any

from . import events
from .http import route
from .paths import CONFIG_DIR

SETTINGS_FILE = CONFIG_DIR / "settings.json"
LANGUAGES = ("pt-BR", "en")  # more languages later: add the code here and a catalogue in the interface
WALLPAPERS = ("rio", "mountains", "alba", "custom")
SCALES = (1.0, 1.25, 1.5)
KEYBOARDS = ("br", "us", "us-intl", "pt", "es", "gb")

DEFAULTS: dict[str, Any] = {
    "language": "pt-BR",
    "theme": "light",                 # light | dark
    "accent": "#e0662f",
    "accent_auto": False,             # accent follows the time of day
    "daylight_glass": True,           # bar/dock/title bars are tinted by the time of day
    "wallpaper": "rio",
    "wallpaper_file": "",             # image path when wallpaper == "custom"
    "wallpaper_chosen": False,        # the user picked one (otherwise new defaults apply)
    "keyboard": "br",
    "clock_24h": True,
    "scale": 1.25,
    "dock": None,                     # pinned dock items in order; None = Alba's default list
    "desktop_positions": {},          # desktop icon file name -> [column from the right, row]
}


def load() -> dict[str, Any]:
    settings = dict(DEFAULTS)
    try:
        stored = json.loads(SETTINGS_FILE.read_text("utf-8"))
        if isinstance(stored, dict):
            settings.update({k: v for k, v in stored.items() if k in DEFAULTS})
    except (OSError, ValueError):
        pass
    return _validated(settings)


def _validated(s: dict[str, Any]) -> dict[str, Any]:
    if s["language"] not in LANGUAGES:
        s["language"] = DEFAULTS["language"]
    if s["theme"] not in ("light", "dark"):
        s["theme"] = "light"
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", str(s["accent"])):
        s["accent"] = DEFAULTS["accent"]
    if s["keyboard"] not in KEYBOARDS:
        s["keyboard"] = DEFAULTS["keyboard"]
    s["wallpaper_file"] = str(s.get("wallpaper_file") or "")[:1024]
    if s["wallpaper"] not in WALLPAPERS or (s["wallpaper"] == "custom" and not s["wallpaper_file"]):
        s["wallpaper"] = DEFAULTS["wallpaper"]
    for key in ("wallpaper_chosen", "accent_auto", "daylight_glass", "clock_24h"):
        s[key] = bool(s[key])
    try:
        s["scale"] = float(s["scale"])
    except (TypeError, ValueError):
        s["scale"] = DEFAULTS["scale"]
    if s["scale"] not in SCALES:
        s["scale"] = DEFAULTS["scale"]
    if s["dock"] is not None:
        items = s["dock"] if isinstance(s["dock"], list) else []
        clean: list[str] = []
        for item in items:
            if isinstance(item, str) and re.fullmatch(r"[\w.\-]{1,200}", item) and item not in clean:
                clean.append(item)
        s["dock"] = clean[:30]
    positions = s["desktop_positions"] if isinstance(s["desktop_positions"], dict) else {}
    s["desktop_positions"] = {
        name[:255]: cell for name, cell in list(positions.items())[:500]
        if isinstance(name, str) and isinstance(cell, list) and len(cell) == 2
        and all(isinstance(n, int) and 0 <= n < 100 for n in cell)
    }
    return s


def save(changes: dict[str, Any]) -> dict[str, Any]:
    settings = load()
    settings.update({k: v for k, v in changes.items() if k in DEFAULTS})
    settings = _validated(settings)
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    SETTINGS_FILE.write_text(json.dumps(settings, indent=2, ensure_ascii=False), "utf-8")
    # The session reads these files at the next login (keyboard layout, language).
    (CONFIG_DIR / "keyboard").write_text(settings["keyboard"] + "\n")
    (CONFIG_DIR / "language").write_text(settings["language"] + "\n")
    return settings


@route("GET", "/api/settings")
def get_settings(_query, _body):
    return {"settings": load(), "keyboards": list(KEYBOARDS), "languages": list(LANGUAGES)}


@route("POST", "/api/settings")
def post_settings(_query, body):
    settings = save(body if isinstance(body, dict) else {})
    events.publish({"type": "settings", "settings": settings})
    return {"settings": settings}
