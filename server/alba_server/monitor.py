"""Activity Monitor: CPU, memory, disk, network and open apps (grouped).

Everything comes from /proc. Each sample keeps the previous one to compute usage (%) and
speeds. Processes are grouped by app: an app is a user process started by the session
(compositor, shell, the user's systemd…) together with all of its children. Firefox, for
example, shows up once, adding up the dozens of processes it creates.

Names of Alba's own apps and of system components are returned as ids (``alba_app`` /
``component``); the interface shows them in the user's language.
"""

from __future__ import annotations

import os
import pwd
import re
import signal
import threading
import time
from pathlib import Path

from . import desktop_entries
from .http import Request, raw_route, response, route
from .errors import not_found

PAGE_SIZE = os.sysconf("SC_PAGE_SIZE")
CLOCK_TICKS = os.sysconf("SC_CLK_TCK")
UID = os.getuid()

# Parts of the system itself: listed under "System processes", never as an app, never ended.
SYSTEM_PROCESSES = {
    "labwc", "alba-session", "alba-shell", "alba_server", "alba_shell", "alba_shell.greeter", "dbus-daemon", "dbus-broker",
    "dbus-run-session", "pipewire", "pipewire-pulse", "wireplumber", "xdg-desktop-portal",
    "xdg-desktop-portal-wlr", "xdg-desktop-portal-gtk", "xdg-document-portal", "xdg-permission-store",
    "flatpak-session-helper", "flatpak-portal", "systemd", "(sd-pam)", "bash", "sh", "agetty", "login",
    "at-spi-bus-launcher", "at-spi2-registryd", "gvfsd", "gvfsd-fuse", "dconf-service", "Xwayland",
    "sudo", "gpg-agent", "ssh-agent", "xdg-dbus-proxy", "bwrap"}
# Components with a friendly name in the interface (i18n key "monitor.component.<id>").
COMPONENTS = {"labwc": "window_manager", "alba_server": "alba_services", "alba_shell": "alba_interface", "alba_shell.greeter": "alba_interface",
              "pipewire": "sound", "pipewire-pulse": "sound", "wireplumber": "sound_policy",
              "Xwayland": "x11_compat", "dbus-daemon": "app_messaging", "dbus-broker": "app_messaging",
              "WebKit": "alba_interface"}
# Processes that only pass things on: what they start is shown on its own.
PASSTHROUGH = {"labwc", "systemd", "alba-session", "dbus-daemon", "dbus-broker", "dbus-run-session", "sh", "bash",
               "dash", "zsh", "fish", "timeout", "sudo", "login"}
SESSION_PATTERN = re.compile(r"-m alba_shell$|-m alba_shell |alba-shell|alba_server")

_lock = threading.Lock()
_previous: dict = {}
_desktop_index: dict | None = None
_desktop_index_time = 0.0


# ---------------------------------------------------------------------------- reading /proc
def _cpu_times() -> list[tuple[int, int]]:
    result = []
    for line in Path("/proc/stat").read_text().splitlines():
        if not line.startswith("cpu"):
            break
        v = [int(x) for x in line.split()[1:]]
        result.append((sum(v[:8]), v[3] + (v[4] if len(v) > 4 else 0)))
    return result  # [all CPUs, cpu0, cpu1, …] as (total, idle)


def _memory() -> dict:
    info = {}
    for line in Path("/proc/meminfo").read_text().splitlines():
        key, value = line.split(":", 1)
        info[key] = int(value.split()[0]) * 1024
    total = info.get("MemTotal", 0)
    return {"total": total, "used": total - info.get("MemAvailable", total),
            "cache": info.get("Cached", 0) + info.get("Buffers", 0),
            "swap_total": info.get("SwapTotal", 0), "swap_used": info.get("SwapTotal", 0) - info.get("SwapFree", 0)}


def _disk_bytes() -> tuple[int, int]:
    read = written = 0
    for line in Path("/proc/diskstats").read_text().splitlines():
        f = line.split()
        # whole disks only (sda, nvme0n1, vda, mmcblk0), not partitions, loop or ram devices
        if re.fullmatch(r"(sd[a-z]+|vd[a-z]+|xvd[a-z]+|hd[a-z]+|nvme\d+n\d+|mmcblk\d+)", f[2]):
            read += int(f[5]) * 512
            written += int(f[9]) * 512
    return read, written


def _network_bytes() -> tuple[int, int]:
    received = sent = 0
    for line in Path("/proc/net/dev").read_text().splitlines()[2:]:
        name, data = line.split(":", 1)
        if name.strip() == "lo" or name.strip().startswith(("veth", "docker", "br-", "virbr")):
            continue
        v = data.split()
        received += int(v[0])
        sent += int(v[8])
    return received, sent


def _processes() -> dict[int, dict]:
    result = {}
    for d in os.listdir("/proc"):
        if not d.isdigit():
            continue
        pid = int(d)
        try:
            stat = Path(f"/proc/{pid}/stat").read_text()
            end = stat.rindex(")")
            comm = stat[stat.index("(") + 1:end]
            fields = stat[end + 2:].split()
            try:
                cmd = [c.decode("utf-8", "replace") for c in Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0") if c]
            except OSError:
                cmd = []
            result[pid] = {"pid": pid, "ppid": int(fields[1]), "comm": comm, "cmd": cmd,
                           "ticks": int(fields[11]) + int(fields[12]), "rss": int(fields[21]) * PAGE_SIZE,
                           "uid": os.stat(f"/proc/{pid}").st_uid, "state": fields[0]}
        except (OSError, ValueError, IndexError):
            continue
    return result


# ---------------------------------------------------------------------------- app names and icons
def _desktop_lookup() -> dict:
    """Program (executable name or Flatpak id) → name and icon, from the .desktop files."""
    global _desktop_index, _desktop_index_time
    if _desktop_index is not None and time.time() - _desktop_index_time < 60:
        return _desktop_index
    index: dict[str, dict] = {}
    for folder in desktop_entries.application_dirs():
        if not folder.is_dir():
            continue
        for path in folder.glob("*.desktop"):
            entry = desktop_entries.read(path)
            if not entry:
                continue
            info = {"name": entry["name"], "icon": entry["icon"], "desktop": path.name}
            index.setdefault(path.stem, info)
            index.setdefault(path.stem.lower(), info)
            words = entry["exec"].split()
            if words:
                program = words[0]
                if program in ("env", "flatpak") and len(words) > 1:
                    program = next((w for w in words[1:] if not w.startswith("-") and "=" not in w and w != "run"),
                                   program)
                index.setdefault(os.path.basename(program), info)
            if entry["wm_class"]:
                index.setdefault(entry["wm_class"].lower(), info)
    _desktop_index, _desktop_index_time = index, time.time()
    return index


def _flatpak_id(pid: int) -> str | None:
    try:
        match = re.search(r"^name=(\S+)", Path(f"/proc/{pid}/root/.flatpak-info").read_text(), re.M)
        return match.group(1) if match else None
    except OSError:
        return None


def _identify(proc: dict) -> dict:
    """What a root process is: one of Alba's apps, a desktop app, or part of the system."""
    cmd = proc["cmd"]
    text = " ".join(cmd)
    match = re.search(r"-m alba_shell\.app\s+(\w+)", text)
    if match:
        return {"name": None, "alba_app": match.group(1), "system": False}
    base = os.path.basename(cmd[0]) if cmd else proc["comm"]
    script = next((os.path.basename(c) for c in cmd[1:4] if c.endswith(".py") or c == "alba_server"), None) \
        if base.startswith("python") else None
    if base.startswith("python") and "-m" in cmd:
        module = cmd[cmd.index("-m") + 1] if cmd.index("-m") + 1 < len(cmd) else ""
        if module in ("alba_server", "alba_shell", "alba_shell.greeter"):
            script = module
    key = script or base
    if key in SYSTEM_PROCESSES or proc["comm"] in SYSTEM_PROCESSES:
        return {"name": None if (COMPONENTS.get(key) or COMPONENTS.get(proc["comm"])) else key,
                "component": COMPONENTS.get(key) or COMPONENTS.get(proc["comm"]), "system": True}
    index = _desktop_lookup()
    flatpak = _flatpak_id(proc["pid"]) if base in ("bwrap", "flatpak") or "/app/" in text else None
    for candidate in filter(None, [flatpak, key, proc["comm"], key.removesuffix("-bin"), proc["comm"].lower()]):
        info = index.get(candidate) or index.get(candidate.lower())
        if info:
            return {"name": info["name"], "icon": info["icon"], "desktop": info["desktop"], "system": False}
    return {"name": proc["comm"], "system": False}


# ---------------------------------------------------------------------------- a full sample
def sample() -> dict:
    now = time.monotonic()
    cpus = _cpu_times()
    memory = _memory()
    disk_read, disk_written = _disk_bytes()
    net_received, net_sent = _network_bytes()
    procs = _processes()

    with _lock:
        before = dict(_previous)
        _previous.update({"time": now, "cpus": cpus, "disk": (disk_read, disk_written),
                          "net": (net_received, net_sent), "ticks": {pid: p["ticks"] for pid, p in procs.items()}})
    elapsed = max(0.05, now - before.get("time", now - 1))

    def cpu_usage(i: int) -> float:
        if "cpus" not in before or i >= len(before["cpus"]):
            return 0.0
        total = cpus[i][0] - before["cpus"][i][0]
        idle = cpus[i][1] - before["cpus"][i][1]
        return round(max(0.0, min(100.0, 100.0 * (total - idle) / total)), 1) if total > 0 else 0.0

    def speed(value: int, key: str, i: int) -> float:
        return max(0, (value - before[key][i]) / elapsed) if key in before else 0

    ticks_before = before.get("ticks", {})
    # CPU per process, in % of one core (like macOS: 200% = two full cores)
    for pid, p in procs.items():
        p["cpu"] = 100.0 * (p["ticks"] - ticks_before.get(pid, p["ticks"])) / CLOCK_TICKS / elapsed

    mine = {pid: p for pid, p in procs.items() if p["uid"] == UID and pid != 2 and p["ppid"] != 2 and p["cmd"]}
    children: dict[int, list[int]] = {}
    for pid, p in procs.items():
        children.setdefault(p["ppid"], []).append(pid)
    session = {pid for pid, p in mine.items()
               if os.path.basename(p["cmd"][0]) in PASSTHROUGH or SESSION_PATTERN.search(" ".join(p["cmd"]))}
    session.add(1)

    def descendants(pid: int) -> list[int]:
        stack, found = [pid], []
        while stack:
            x = stack.pop()
            found.append(x)
            stack.extend(c for c in children.get(x, []) if c in mine)
        return found

    apps, system, seen = [], [], set()
    for pid, p in sorted(mine.items()):
        if pid in seen or (p["ppid"] not in session and p["ppid"] in mine):
            continue
        group = [pid] if pid in session else descendants(pid)
        seen.update(group)
        ident = _identify(p)
        parent = procs.get(p["ppid"], {})
        if (not ident["system"] and not ident.get("alba_app") and not ident.get("desktop")
                and (parent.get("comm") == "systemd" or p["ppid"] == 1 or p["comm"].startswith("WebKit"))):
            # background service without a window (or the web engine of the interface itself)
            component = "alba_interface" if p["comm"].startswith("WebKit") else COMPONENTS.get(p["comm"])
            ident = {"name": None if component else p["comm"], "component": component, "system": True}
        item = {"pid": pid, "name": ident["name"], "alba_app": ident.get("alba_app"),
                "component": ident.get("component"), "icon": ident.get("icon", ""), "desktop": ident.get("desktop"),
                "processes": len(group), "cpu": round(sum(procs[x]["cpu"] for x in group), 1),
                "memory": sum(procs[x]["rss"] for x in group), "protected": ident["system"] or pid in session}
        (system if item["protected"] else apps).append(item)

    def merge(items: list[dict]) -> list[dict]:
        """Join entries with the same identity (several loose processes of one program)."""
        by_key: dict[str, dict] = {}
        for a in items:
            key = a["alba_app"] or a["component"] or a["name"] or str(a["pid"])
            existing = by_key.get(key)
            if existing:
                existing["cpu"] = round(existing["cpu"] + a["cpu"], 1)
                existing["memory"] += a["memory"]
                existing["processes"] += a["processes"]
                existing["pids"].append(a["pid"])
            else:
                by_key[key] = dict(a, pids=[a["pid"]])
        return sorted(by_key.values(), key=lambda a: (-a["cpu"], -a["memory"]))

    try:
        load = os.getloadavg()
    except OSError:
        load = (0, 0, 0)
    return {
        "cpu": {"total": cpu_usage(0), "cores": [cpu_usage(i) for i in range(1, len(cpus))],
                "load": [round(x, 2) for x in load]},
        "memory": memory,
        "disk": {"read": speed(disk_read, "disk", 0), "write": speed(disk_written, "disk", 1)},
        "network": {"received": speed(net_received, "net", 0), "sent": speed(net_sent, "net", 1)},
        "apps": merge(apps),
        "system": merge(system),
        "process_count": len(procs),
        "user": pwd.getpwuid(UID).pw_name,
    }


def end(pids: list[int], force: bool) -> int:
    """End user apps (with all their child processes). System parts are never ended."""
    procs = _processes()
    mine = {pid for pid, p in procs.items() if p["uid"] == UID}
    children: dict[int, list[int]] = {}
    for pid, p in procs.items():
        children.setdefault(p["ppid"], []).append(pid)
    targets: list[int] = []
    for pid in pids:
        p = procs.get(int(pid))
        if not p or int(pid) not in mine:
            continue
        if _identify(p)["system"] or SESSION_PATTERN.search(" ".join(p["cmd"])) or p["comm"] == "labwc":
            continue
        stack = [int(pid)]
        while stack:
            x = stack.pop()
            targets.append(x)
            stack.extend(c for c in children.get(x, []) if c in mine)
    sig = signal.SIGKILL if force else signal.SIGTERM
    ended = 0
    for pid in reversed(targets):  # children first
        try:
            os.kill(pid, sig)
            ended += 1
        except OSError:
            pass
    return ended


@route("GET", "/api/monitor")
def get_sample(_query, _body):
    return sample()


@route("POST", "/api/monitor/end")
def post_end(_query, body):
    pids = [int(x) for x in (body.get("pids") or [])][:200]
    return {"ended": end(pids, bool(body.get("force")))}


@raw_route("GET", "/api/icon")
def app_icon(request: Request) -> bytes:
    path = desktop_entries.icon_path(request.query.get("name", ""))
    if path is None:
        raise not_found("no_icon")
    content_type = "image/svg+xml" if path.suffix == ".svg" else "image/png"
    return response(200, path.read_bytes(), content_type, ["Cache-Control: max-age=86400"])
