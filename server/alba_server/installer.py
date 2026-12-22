"""Installation from the live session: disks, time zones, and running the installer script.

The installer streams its output over /ws/install:
  {"type": "line", "text": str} … then {"type": "exit", "code": n}
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

from .errors import ApiError, forbidden
from .http import WebSocket, route, socket
from .paths import run
from .runtime import RUNTIME
from .settings import KEYBOARDS, LANGUAGES

MIN_DISK = 8 * 1024 ** 3


@route("GET", "/api/install/disks")
def disks(_query, _body):
    if not RUNTIME.live:
        raise forbidden("live_session_only")
    code, out, err = run("lsblk", "-J", "-b", "-d", "-o", "NAME,SIZE,MODEL,TYPE,RM,RO,TRAN")
    if code != 0:
        raise ApiError(500, "disk_list_failed", err.strip())
    found = []
    for disk in json.loads(out).get("blockdevices", []):
        name = str(disk.get("name", ""))
        if disk.get("type") != "disk" or disk.get("ro") in (True, "1") or name.startswith(("loop", "sr", "zram")):
            continue
        size = int(disk.get("size") or 0)
        if size >= MIN_DISK:
            found.append({"path": f"/dev/{name}", "size": size, "model": (disk.get("model") or "").strip(),
                          "removable": disk.get("rm") in (True, "1")})
    return {"disks": found}


@route("GET", "/api/install/options")
def options(_query, _body):
    zones = []
    try:
        for line in Path("/usr/share/zoneinfo/zone1970.tab").read_text().splitlines():
            if line and not line.startswith("#"):
                zones.append(line.split("\t")[2])
    except (OSError, IndexError):
        zones = ["America/Sao_Paulo"]
    return {"timezones": sorted(set(zones)), "default_timezone": "America/Sao_Paulo",
            "keyboards": list(KEYBOARDS), "languages": list(LANGUAGES)}


@socket("/ws/install")
async def install_socket(ws: WebSocket) -> None:
    if not RUNTIME.live:
        await ws.send_json({"type": "error", "code": "live_session_only"})
        await ws.close()
        return
    answers = await ws.receive()
    if answers is None:
        return
    script = str(RUNTIME.installer)
    import os
    cmd = [script] if os.getuid() == 0 else ["sudo", "-n", script]
    proc = await asyncio.create_subprocess_exec(*cmd, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                                                stderr=asyncio.subprocess.STDOUT)
    assert proc.stdin is not None and proc.stdout is not None
    proc.stdin.write(answers.encode("utf-8"))
    await proc.stdin.drain()
    proc.stdin.close()
    while line := await proc.stdout.readline():
        await ws.send_json({"type": "line", "text": line.decode("utf-8", errors="replace").rstrip()})
    await ws.send_json({"type": "exit", "code": await proc.wait()})
    await ws.close()
