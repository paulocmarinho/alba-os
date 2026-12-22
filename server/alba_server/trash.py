"""Trash, following the freedesktop.org Trash specification (~/.local/share/Trash)."""

from __future__ import annotations

import datetime as dt
import shutil
import urllib.parse
from pathlib import Path

from .errors import bad_request
from .http import route
from .paths import HOME, TRASH_DIR, in_home, kind_of, require_writable, resolve

FILES = TRASH_DIR / "files"
INFO = TRASH_DIR / "info"


def _original_path(name: str) -> Path | None:
    try:
        for line in (INFO / f"{name}.trashinfo").read_text().splitlines():
            if line.startswith("Path="):
                return Path(urllib.parse.unquote(line[5:]))
    except OSError:
        pass
    return None


@route("POST", "/api/trash")
def move_to_trash(_query, body):
    source = resolve(body.get("path", ""))
    require_writable(source)
    if source == HOME:
        raise bad_request("cannot_trash_home")
    FILES.mkdir(parents=True, exist_ok=True)
    INFO.mkdir(parents=True, exist_ok=True)
    name, n = source.name, 1
    while (FILES / name).exists() or (INFO / f"{name}.trashinfo").exists():
        n += 1
        name = f"{source.stem} ({n}){source.suffix}"
    (INFO / f"{name}.trashinfo").write_text(
        "[Trash Info]\nPath={}\nDeletionDate={}\n".format(
            urllib.parse.quote(str(source)), dt.datetime.now().strftime("%Y-%m-%dT%H:%M:%S")))
    shutil.move(str(source), str(FILES / name))
    return {"ok": True}


@route("GET", "/api/trash")
def list_trash(_query, _body):
    items = []
    if FILES.is_dir():
        for item in sorted(FILES.iterdir(), key=lambda p: p.name.lower()):
            original = _original_path(item.name)
            items.append({"name": item.name, "path": str(item), "original": str(original or ""),
                          "type": "folder" if item.is_dir() else "file", "kind": kind_of(item)})
    return {"items": items}


@route("POST", "/api/trash/restore")
def restore(_query, body):
    item = resolve(body.get("path", ""))
    if item.parent != FILES:
        raise bad_request("not_in_trash")
    target = _original_path(item.name)
    if target is None or not in_home(target.parent if target.parent.exists() else HOME):
        target = HOME / item.name
    if target.exists():
        target = target.with_name(f"{target.stem} (restored){target.suffix}")
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(item), str(target))
    (INFO / f"{item.name}.trashinfo").unlink(missing_ok=True)
    return {"ok": True, "path": str(target)}


@route("POST", "/api/trash/empty")
def empty(_query, _body):
    for folder in (FILES, INFO):
        if folder.is_dir():
            for item in folder.iterdir():
                if item.is_dir() and not item.is_symlink():
                    shutil.rmtree(item, ignore_errors=True)
                else:
                    item.unlink(missing_ok=True)
    return {"ok": True}
