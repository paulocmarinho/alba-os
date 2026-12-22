"""Files: listing folders, reading and writing text, creating, renaming, copying and moving,
removable drives and opening files in the default program."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

from .errors import ApiError, bad_request, conflict, failed, not_found
from .http import Request, file_response, raw_route, route
from .paths import (HOME, STANDARD_FOLDERS, clean_env, desktop_dir, ensure_standard_folders, free_name, in_home,
                    is_writable, kind_of, require_writable, resolve, run, user_dir, valid_name)

MAX_TEXT = 2 * 1024 * 1024
MAX_RAW_FILE = 64 * 1024 * 1024
FOLDER_ICONS = {"DOCUMENTS": "file", "DOWNLOAD": "download", "PICTURES": "image", "MUSIC": "music", "VIDEOS": "video"}


def entry(path: Path) -> dict:
    st = path.stat()
    return {"name": path.name, "path": str(path), "type": "folder" if path.is_dir() else "file",
            "kind": kind_of(path), "size": st.st_size, "modified": int(st.st_mtime)}


@route("GET", "/api/places")
def places(_query, _body):
    """Sidebar of the Files app. Names of standard folders come from xdg-user-dirs (localised)."""
    ensure_standard_folders()
    result = [{"id": "home", "name": None, "path": str(HOME), "icon": "home"},
              {"id": "desktop", "name": desktop_dir().name, "path": str(desktop_dir()), "icon": "monitor"}]
    for key in STANDARD_FOLDERS:
        folder = user_dir(key)
        if folder and folder.is_dir():
            result.append({"id": key.lower(), "name": folder.name, "path": str(folder), "icon": FOLDER_ICONS[key]})
    result.append({"id": "computer", "name": None, "path": "/", "icon": "disk"})
    return {"places": result}


@route("GET", "/api/files")
def list_folder(query, _body):
    folder = resolve(query.get("path", "~"))
    if not folder.is_dir():
        raise bad_request("not_a_folder")
    show_hidden = query.get("hidden") == "1"
    try:
        children = list(os.scandir(folder))
    except PermissionError as e:
        raise ApiError(403, "folder_not_readable", str(e)) from e
    items = []
    for child in children:
        if not show_hidden and child.name.startswith("."):
            continue
        try:
            items.append(entry(Path(child.path)))
        except OSError:
            continue
    items.sort(key=lambda i: (i["type"] != "folder", i["name"].lower()))
    parent = str(folder.parent) if folder != folder.parent else None
    return {"path": str(folder), "parent": parent, "items": items, "writable": is_writable(folder)}


@route("GET", "/api/text")
def read_text(query, _body):
    path = resolve(query.get("path", ""))
    if not path.is_file():
        raise bad_request("not_a_file")
    if path.stat().st_size > MAX_TEXT:
        raise ApiError(413, "file_too_large", limit=MAX_TEXT)
    return {"path": str(path), "content": path.read_bytes().decode("utf-8", errors="replace"),
            "writable": in_home(path)}


@route("POST", "/api/text")
def write_text(_query, body):
    path = resolve(body.get("path", ""), must_exist=False)
    require_writable(path.parent)
    content = str(body.get("content", ""))
    if len(content.encode("utf-8")) > MAX_TEXT:
        raise ApiError(413, "file_too_large", limit=MAX_TEXT)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    return {"ok": True, "path": str(path)}


@raw_route("GET", "/api/file")
def raw_file(request: Request) -> bytes:
    path = resolve(request.query.get("path", ""))
    if not path.is_file():
        raise bad_request("not_a_file")
    if path.stat().st_size > MAX_RAW_FILE:
        raise ApiError(413, "file_too_large", limit=MAX_RAW_FILE)
    return file_response(path)


def _create(body, make) -> dict:
    parent = resolve(body.get("parent", "~"))
    require_writable(parent)
    target = parent / valid_name(body.get("name"))
    if target.exists():
        raise conflict("name_taken", name=target.name)
    make(target)
    return {"ok": True, "path": str(target)}


@route("POST", "/api/folder")
def new_folder(_query, body):
    return _create(body, lambda p: p.mkdir())


@route("POST", "/api/file/new")
def new_file(_query, body):
    """An empty file (e.g. "New text document.txt")."""
    return _create(body, lambda p: p.touch())


@route("POST", "/api/rename")
def rename(_query, body):
    source = resolve(body.get("path", ""))
    require_writable(source)
    target = source.parent / valid_name(body.get("name"))
    if target.exists():
        raise conflict("name_taken", name=target.name)
    source.rename(target)
    return {"ok": True, "path": str(target)}


@route("POST", "/api/paste")
def paste(_query, body):
    """Copy or move items into a folder (copy/cut and paste, drag and drop)."""
    target_folder = resolve(body.get("target", ""))
    if not target_folder.is_dir():
        raise bad_request("not_a_folder")
    require_writable(target_folder)
    action = body.get("action")
    if action not in ("copy", "move"):
        raise bad_request("unknown_action", action=action)
    done = []
    for text in list(body.get("items") or [])[:500]:
        source = resolve(str(text))
        if action == "move":
            require_writable(source)
            if source == HOME:
                raise bad_request("cannot_move_home")
            if source.parent == target_folder:
                continue  # already there
        if source.is_dir() and (target_folder == source or source in target_folder.parents):
            raise bad_request("cannot_paste_into_itself", name=source.name)
        target = free_name(target_folder, source.name)
        try:
            if action == "move":
                shutil.move(str(source), str(target))
            elif source.is_dir():
                shutil.copytree(source, target, symlinks=True)
            else:
                shutil.copy2(source, target)
        except OSError as e:
            raise failed(f"{action}_failed", str(e), name=source.name) from e
        done.append(str(target))
    return {"ok": True, "items": done}


@route("POST", "/api/open")
def open_with_default_app(_query, body):
    """Open a file in the system's default program (PDF, video, spreadsheet…)."""
    path = resolve(str(body.get("path", "")))
    program = shutil.which("gio") or shutil.which("xdg-open")
    if not program:
        raise failed("no_opener")
    cmd = [program, "open", str(path)] if program.endswith("gio") else [program, str(path)]
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=15, env=clean_env())
    if result.returncode != 0:
        raise not_found("no_app_for_file", path=str(path))
    return {"ok": True}


# ---------------------------------------------------------------------------- removable drives
@route("GET", "/api/drives")
def drives(_query, _body):
    """USB sticks, memory cards and external disks (mounted or not)."""
    code, out, _ = run("lsblk", "-J", "-b", "-o", "NAME,PATH,SIZE,LABEL,FSTYPE,MOUNTPOINT,RM,HOTPLUG,TYPE,MODEL")
    if code != 0:
        return {"drives": []}
    found = []

    def visit(dev, model=""):
        model = (dev.get("model") or model or "").strip()
        removable = dev.get("rm") in (True, "1") or dev.get("hotplug") in (True, "1")
        if dev.get("type") == "part" or (dev.get("type") == "disk" and not dev.get("children")):
            if removable and dev.get("fstype") and dev.get("fstype") not in ("swap", "crypto_LUKS"):
                found.append({"device": dev.get("path"), "label": dev.get("label") or model or None,
                              "size": int(dev.get("size") or 0), "mountpoint": dev.get("mountpoint") or None})
        for child in dev.get("children") or []:
            if removable:
                child.setdefault("rm", True)
            visit(child, model)

    for dev in json.loads(out).get("blockdevices", []):
        if not str(dev.get("name", "")).startswith(("loop", "sr", "zram")):
            visit(dev)
    return {"drives": found}


@route("POST", "/api/drive")
def drive_action(_query, body):
    device = str(body.get("device", ""))
    if not re.fullmatch(r"/dev/[a-zA-Z0-9]+", device):
        raise bad_request("invalid_device")
    if not shutil.which("udisksctl"):
        raise failed("udisks_missing")
    if body.get("action") == "mount":
        code, out, err = run("udisksctl", "mount", "--no-user-interaction", "-b", device, timeout=30)
        if code != 0:
            raise failed("mount_failed", (err or out).strip())
        match = re.search(r" at (/\S+)", out)
        return {"ok": True, "path": match.group(1).rstrip(".") if match else None}
    if body.get("action") == "eject":
        code, _, err = run("udisksctl", "unmount", "--no-user-interaction", "-b", device, timeout=60)
        if code != 0:
            raise failed("drive_busy", err.strip())
        disk = re.sub(r"p?\d+$", "", device) if re.search(r"(sd[a-z]|mmcblk\d+p|nvme\d+n\d+p)\d+$", device) else device
        run("udisksctl", "power-off", "--no-user-interaction", "-b", disk, timeout=30)
        return {"ok": True}
    raise bad_request("unknown_action", action=body.get("action"))
