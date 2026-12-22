"""The desktop: what is in the Desktop folder, and shortcuts to files, programs and Alba's apps."""

from __future__ import annotations

import os
import re
import shutil
import urllib.parse
from pathlib import Path

from . import desktop_entries, events
from .errors import bad_request, not_found
from .http import route
from .paths import desktop_dir, free_name, kind_of, resolve

ALBA_APPS = ("files", "terminal", "notes", "settings", "music", "store", "monitor")


def _shortcut_app(path: Path) -> dict | None:
    entry = desktop_entries.read(path)
    if not entry:
        return None
    match = re.match(r"\s*alba-app\s+([a-z]+)", entry["exec"])
    icon = f"/api/icon?name={urllib.parse.quote(entry['icon'])}" if not match and entry["icon"] else ""
    return {"name": entry["name"], "alba_app": match.group(1) if match else None, "icon": icon}


@route("GET", "/api/desktop")
def list_desktop(_query, _body):
    folder = desktop_dir()
    items = []
    try:
        children = sorted(os.scandir(folder), key=lambda e: e.name.lower())
    except OSError:
        children = []
    for child in children:
        if child.name.startswith("."):
            continue
        path = Path(child.path)
        item = {"name": child.name, "path": str(path), "type": "folder" if path.is_dir() else "file",
                "kind": kind_of(path) if path.exists() else "file", "shortcut": path.is_symlink(),
                "size": path.stat().st_size if path.exists() and path.is_file() else 0}
        if path.suffix == ".desktop" and path.is_file():
            app = _shortcut_app(path)
            if app:
                item.update(type="app", name=app["name"], alba_app=app["alba_app"], icon=app["icon"])
        items.append(item)
    return {"path": str(folder), "items": items}


@route("POST", "/api/desktop/shortcut")
def add_shortcut(_query, body):
    """Put a shortcut on the desktop: to a file or folder, to a program, or to one of Alba's apps."""
    folder = desktop_dir()
    if body.get("path"):
        target = resolve(str(body["path"]))
        shortcut = free_name(folder, target.name)
        shortcut.symlink_to(target)
    elif body.get("alba_app"):
        app = str(body["alba_app"])
        if app not in ALBA_APPS:
            raise bad_request("unknown_app", app=app)
        shortcut = free_name(folder, f"alba-{app}.desktop")
        shortcut.write_text(f"[Desktop Entry]\nType=Application\nName={app}\nExec=alba-app {app}\nIcon=alba\n")
        shortcut.chmod(0o755)
    elif body.get("desktop"):
        source = desktop_entries.find(str(body["desktop"]))
        if not source:
            raise not_found("app_not_found")
        shortcut = free_name(folder, source.name)
        shutil.copyfile(source, shortcut)
        shortcut.chmod(0o755)
    else:
        raise bad_request("nothing_to_add")
    events.publish({"type": "desktop"})
    return {"ok": True, "path": str(shortcut)}
