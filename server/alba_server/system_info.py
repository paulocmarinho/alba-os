"""About this computer: user, machine, versions, memory, disk and uptime."""

from __future__ import annotations

import json
import os
import platform
import pwd
import re
import shutil
from pathlib import Path

from . import VERSION
from .http import route
from .paths import HOME, SHARE_DIR
from .runtime import RUNTIME

BUILD_INFO = SHARE_DIR / "build-info.json"


def build_info() -> dict:
    """What was installed: {"version", "commit", "date", "sleeve": {...}} (written by CI)."""
    try:
        return json.loads(BUILD_INFO.read_text("utf-8"))
    except (OSError, ValueError):
        return {"version": VERSION, "commit": "", "date": 0}


def os_release() -> dict[str, str]:
    data: dict[str, str] = {}
    for path in ("/etc/os-release", "/usr/lib/os-release"):
        try:
            for line in Path(path).read_text().splitlines():
                key, sep, value = line.partition("=")
                if sep:
                    data[key] = value.strip().strip('"')
            break
        except OSError:
            continue
    return data


def memory() -> tuple[int, int]:
    info = {}
    try:
        for line in Path("/proc/meminfo").read_text().splitlines():
            key, value = line.split(":", 1)
            info[key] = int(value.split()[0]) * 1024
    except (OSError, ValueError):
        return 0, 0
    total = info.get("MemTotal", 0)
    return total, total - info.get("MemAvailable", total)


def cpu_model() -> str:
    try:
        for line in Path("/proc/cpuinfo").read_text().splitlines():
            if line.startswith("model name"):
                return re.sub(r"\s+", " ", line.split(":", 1)[1]).strip()
    except OSError:
        pass
    return platform.processor() or ""


@route("GET", "/api/system")
def system(_query, _body):
    user = pwd.getpwuid(os.getuid())
    total, used = memory()
    disk = shutil.disk_usage(str(HOME))
    try:
        uptime = float(Path("/proc/uptime").read_text().split()[0])
    except (OSError, ValueError):
        uptime = 0
    return {
        "user": user.pw_name,
        "full_name": (user.pw_gecos or "").split(",")[0] or user.pw_name,
        "hostname": platform.node(),
        "os_name": os_release().get("PRETTY_NAME", "Alba OS"),
        "version": VERSION,
        "kernel": platform.release(),
        "cpu": cpu_model(),
        "cores": os.cpu_count() or 1,
        "memory_total": total,
        "memory_used": used,
        "disk_total": disk.total,
        "disk_used": disk.used,
        "uptime_seconds": int(uptime),
        "live": RUNTIME.live,
        "home": str(HOME),
        "commit": build_info().get("commit", ""),
    }
