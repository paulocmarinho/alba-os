"""Updates: Alba itself (packages published on GitHub), the system (pacman) and Store apps (Flatpak).

Progress is streamed to the interface as ``update_progress`` events:
  {"part": "alba" | "system" | "store" | "done", "step": <step id> | None,
   "package": <name> | None, "index": n, "total": m, "progress": 0..1 | None}
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import time
import urllib.request
from pathlib import Path

from . import VERSION, admin, apps, events, store
from .errors import ApiError, conflict
from .http import route
from .runtime import RUNTIME
from .system_info import build_info

REPOSITORY = "paulocmarinho/alba-os"
PACMAN_PROGRESS = re.compile(r"\(\s*(\d+)/(\d+)\)\s+(upgrading|installing|reinstalling)\s+(\S+)")


def _fetch_json(url: str):
    request = urllib.request.Request(url, headers={"User-Agent": f"AlbaOS/{VERSION}",
                                                   "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(request, timeout=12) as r:
        return json.loads(r.read().decode("utf-8"))


def check_alba() -> dict:
    current = build_info()
    if RUNTIME.live:
        return {"current": current, "latest": None, "available": False, "live": True}
    try:
        release = _fetch_json(f"https://api.github.com/repos/{REPOSITORY}/releases/latest")
        asset = next((a for a in release.get("assets", []) if a.get("name") == "build-info.json"), None)
        if asset is None:
            return {"current": current, "latest": None, "available": False, "live": False}
        latest = _fetch_json(asset["browser_download_url"])
    except Exception:  # noqa: BLE001 - offline or GitHub unavailable
        return {"current": current, "latest": None, "available": False, "live": False, "error": "check_failed"}
    available = int(latest.get("date") or 0) > int(current.get("date") or 0) and latest.get("commit") != current.get("commit")
    return {"current": current, "latest": latest, "available": available, "live": False}


@route("GET", "/api/update")
def get_update(_query, _body):
    return check_alba()


@route("GET", "/api/update/all")
def get_all_updates(query, _body):
    """Alba, the system and Store apps, for "Update all"."""
    alba = check_alba()
    if alba.get("live"):
        return {"alba": alba}
    try:
        store_updates = store.pending_updates()
    except Exception:  # noqa: BLE001
        store_updates = []
    return {"alba": alba, "system": apps.pending_system_updates(force=query.get("force") == "1"),
            "store": {"pending": len(store_updates), "apps": store_updates},
            "reboot_required": apps.reboot_required()}


def _progress(part: str, step: str | None = None, package: str | None = None, index: int = 0, total: int = 0,
              progress: float | None = None) -> None:
    events.publish({"type": "update_progress", "part": part, "step": step, "package": package, "index": index,
                    "total": total, "progress": progress})


def _run_with_progress(cmd: list[str], part: str, timeout: float = 7200) -> bool:
    """Run one update step, streaming its progress. Returns True if a reboot is needed."""
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1,
                            env={**os.environ, "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8"})
    lines: list[str] = []
    reboot = False
    last, start = 0.0, time.monotonic()
    assert proc.stdout is not None
    for line in proc.stdout:
        line = line.rstrip()
        if not line:
            continue
        lines.append(line)
        if line == "REBOOT":
            reboot = True
            continue
        now = time.monotonic()
        match = PACMAN_PROGRESS.search(line)
        if match:
            index, total = int(match.group(1)), int(match.group(2))
            _progress(part, "package", match.group(4), index, total, index / max(1, total))
        elif line.startswith("STEP "):
            _progress(part, line[5:].strip())
        elif now - last > 0.3:
            _progress(part)
        last = now
        if now - start > timeout:
            proc.kill()
            raise ApiError(500, "update_timeout")
    if proc.wait() != 0:
        raise admin.error_from_output("\n".join(lines), "update_failed")
    return reboot


def install_updates(parts: list[str]) -> dict:
    done = {"alba": False, "system": False, "store": False, "reboot": False}
    if "alba" in parts:
        _progress("alba", "start")
        _run_with_progress(admin.command("update"), "alba")
        done["alba"] = True
    if "system" in parts:
        done["reboot"] = _run_with_progress(admin.command("upgrade-system"), "system")
        done["system"] = True
        apps.pending_system_updates(force=True)
    if "store" in parts and shutil.which("flatpak"):
        _progress("store", "start")
        _run_with_progress(["flatpak", "update", "--user", "-y", "--noninteractive"], "store")
        done["store"] = True
    done["reboot"] = done["reboot"] or apps.reboot_required()
    _progress("done", progress=1)
    return {"ok": True, **done, "current": build_info()}


@route("POST", "/api/update")
def post_update(_query, body):
    if RUNTIME.live:
        raise conflict("live_session_not_updated")
    parts = body.get("parts") if isinstance(body.get("parts"), list) else ["alba"]
    return install_updates([str(p) for p in parts])


UPDATE_PHASE = Path("/var/lib/alba/update-transaction/phase")


def confirm_update_in_background() -> None:
    """This version just started serving: if it came from an update not yet confirmed, keep it.
    Until then alba-admin holds a backup, and an update never confirmed is undone at the next boot."""
    if RUNTIME.live or os.getuid() == 0 or not os.path.exists(admin.HELPER):
        return
    try:
        phase = UPDATE_PHASE.read_text().strip()
    except OSError:
        return
    if phase == "installed":
        admin.run_detached("confirm-update")


def apply_system_settings_in_background() -> None:
    """System changes that need root (polkit rules, splash, boot menu, login screen) are applied by
    the helper, which is idempotent; run it at every start so a new version takes effect."""
    if RUNTIME.live or os.getuid() == 0 or not os.path.exists(admin.HELPER):
        return
    admin.run_detached("apply-system-settings")
