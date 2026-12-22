"""Networking through NetworkManager (nmcli): Wi-Fi, wired and the current connection."""

from __future__ import annotations

import re
import shutil
import subprocess

from . import events
from .errors import ApiError, bad_request
from .http import route


def _nmcli(*args: str, timeout: float = 20) -> tuple[int, str, str]:
    if not shutil.which("nmcli"):
        raise ApiError(500, "networkmanager_missing")
    try:
        result = subprocess.run(["nmcli", *args], capture_output=True, text=True, timeout=timeout,
                                env={"LANG": "C", "LC_ALL": "C", "PATH": "/usr/bin:/bin"})
    except subprocess.TimeoutExpired as e:
        raise ApiError(500, "network_timeout") from e
    return result.returncode, result.stdout, result.stderr


def _fields(line: str) -> list[str]:
    """Split a "nmcli -t" line (":" separates fields; "\\:" is a literal colon)."""
    return [p.replace("\\:", ":").replace("\\\\", "\\") for p in re.split(r"(?<!\\):", line)]


def _error(out: str, err: str) -> ApiError:
    text = (err or out).strip()
    if "Secrets were required" in text or "802-11-wireless-security.psk" in text or "password" in text.lower():
        return ApiError(400, "wrong_password")
    if "No network with SSID" in text:
        return ApiError(404, "network_out_of_range")
    if "not authorized" in text.lower():
        return ApiError(403, "network_not_authorized")
    return ApiError(500, "network_failed", text.splitlines()[-1] if text else "")


def status() -> dict:
    devices = []
    code, out, _ = _nmcli("-t", "-f", "DEVICE,TYPE,STATE,CONNECTION", "device")
    if code == 0:
        for line in out.splitlines():
            f = _fields(line)
            if len(f) < 4 or f[1] not in ("wifi", "ethernet"):
                continue
            devices.append({"device": f[0], "type": f[1], "state": f[2], "connected": f[2].startswith("connected"),
                            "name": f[3] if f[3] != "--" else ""})
    code, out, _ = _nmcli("radio", "wifi")
    wired = next((d for d in devices if d["type"] == "ethernet" and d["connected"]), None)
    wifi = next((d for d in devices if d["type"] == "wifi" and d["connected"]), None)
    signal = next((n["signal"] for n in networks(rescan=False) if n["active"]), None) if wifi else None
    return {
        "has_wifi": any(d["type"] == "wifi" for d in devices),
        "wifi_enabled": code == 0 and out.strip() == "enabled",
        "wifi": {"name": wifi["name"], "signal": signal} if wifi else None,
        "wired": {"name": wired["name"], "device": wired["device"]} if wired else None,
        "online": bool(wifi or wired),
        "addresses": _addresses(),
    }


def _addresses() -> list[str]:
    try:
        result = subprocess.run(["ip", "-4", "-o", "addr", "show", "scope", "global"], capture_output=True,
                                text=True, timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        return []
    return re.findall(r"inet ([\d.]+)", result.stdout)


def saved_connections() -> set[str]:
    code, out, _ = _nmcli("-t", "-f", "NAME,TYPE", "connection", "show")
    if code != 0:
        return set()
    return {f[0] for f in (_fields(line) for line in out.splitlines()) if len(f) >= 2 and f[1] == "802-11-wireless"}


def active_connections() -> list[str]:
    code, out, _ = _nmcli("-t", "-f", "NAME", "connection", "show", "--active")
    return [line.replace("\\:", ":") for line in out.splitlines()] if code == 0 else []


def networks(rescan: bool = True) -> list[dict]:
    code, out, _ = _nmcli("-t", "-f", "IN-USE,SSID,SIGNAL,SECURITY", "device", "wifi", "list",
                          "--rescan", "yes" if rescan else "no", timeout=30)
    if code != 0:
        return []
    seen: dict[str, dict] = {}
    for line in out.splitlines():
        f = _fields(line)
        if len(f) < 4 or not f[1]:
            continue  # hidden networks have no name
        try:
            signal = int(f[2])
        except ValueError:
            signal = 0
        security = f[3].strip()
        item = {"ssid": f[1], "signal": signal, "secured": security not in ("", "--"),
                "enterprise": "802.1X" in security, "active": f[0].strip() == "*"}
        old = seen.get(f[1])
        if not old or item["active"] or (not old["active"] and signal > old["signal"]):
            seen[f[1]] = item
    saved = saved_connections()
    result = list(seen.values())
    for n in result:
        n["saved"] = n["ssid"] in saved
    result.sort(key=lambda n: (not n["active"], not n["saved"], -n["signal"]))
    return result


def set_wifi(enabled: bool) -> None:
    code, out, err = _nmcli("radio", "wifi", "on" if enabled else "off")
    if code != 0:
        raise _error(out, err)


def connect(ssid: str, password: str | None) -> None:
    ssid = (ssid or "").strip()
    if not ssid or len(ssid) > 64:
        raise bad_request("no_network_chosen")
    if ssid in saved_connections() and not password:
        code, out, err = _nmcli("connection", "up", "id", ssid, timeout=45)
    else:
        args = ["device", "wifi", "connect", ssid]
        if password:
            if len(password) < 8:
                raise bad_request("wifi_password_too_short", minimum=8)
            args += ["password", password]
        code, out, err = _nmcli(*args, timeout=45)
        if code != 0 and ssid not in active_connections():
            # A failed attempt with a wrong password leaves a broken saved connection behind.
            _nmcli("connection", "delete", "id", ssid)
    if code != 0:
        raise _error(out, err)


def disconnect() -> None:
    code, out, _ = _nmcli("-t", "-f", "DEVICE,TYPE,STATE", "device")
    for line in out.splitlines():
        f = _fields(line)
        if len(f) >= 3 and f[1] == "wifi" and f[2].startswith("connected"):
            _nmcli("device", "disconnect", f[0])


def forget(ssid: str) -> None:
    code, out, err = _nmcli("connection", "delete", "id", ssid)
    if code != 0:
        raise _error(out, err)


@route("GET", "/api/network")
def get_status(_query, _body):
    return status()


@route("GET", "/api/network/wifi")
def get_networks(query, _body):
    return {"networks": networks(rescan=query.get("rescan") == "1")}


@route("POST", "/api/network/wifi")
def wifi_action(_query, body):
    action = body.get("action")
    if action == "enable":
        set_wifi(bool(body.get("enabled")))
    elif action == "connect":
        connect(str(body.get("ssid", "")), body.get("password") or None)
    elif action == "disconnect":
        disconnect()
    elif action == "forget":
        forget(str(body.get("ssid", "")))
    else:
        raise bad_request("unknown_action", action=action)
    current = status()
    events.publish({"type": "network", "network": current})
    return current
