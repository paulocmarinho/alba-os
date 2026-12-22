"""App manager: what is installed, uninstalling, default apps and apps that open at login."""

from __future__ import annotations

import configparser
import re
import shutil
import subprocess
import time
from pathlib import Path

from . import admin, auth, desktop_entries, events, store
from .errors import bad_request, forbidden, not_found
from .http import route
from .paths import HOME, SHARE_DIR

SYSTEM_APP_DIRS = [Path("/usr/share/applications"), Path("/usr/local/share/applications")]
AUTOSTART_DIR = HOME / ".config" / "autostart"
MIMEAPPS = HOME / ".config" / "mimeapps.list"
ALBA_PACKAGES = SHARE_DIR / "packages.txt"
# Packages that can never be removed from the Apps screen (plus everything Alba itself needs).
PROTECTED = {"base", "linux", "linux-firmware", "linux-lts", "systemd", "pacman", "sudo", "bash", "glibc", "grub",
             "efibootmgr", "mkinitcpio", "networkmanager", "polkit", "dbus", "pipewire", "wireplumber", "python",
             "python-gobject", "flatpak", "plymouth"}
ALBA_APPS = ("files", "music", "notes", "terminal", "store", "monitor", "settings")
# Technical tools Arch installs along the way that are not "apps" for the person using Alba.
HIDDEN = {"foot", "footclient", "foot-server", "org.codeberg.dnkl.foot", "org.codeberg.dnkl.footclient",
          "org.codeberg.dnkl.foot-server", "qv4l2", "qvidcap", "avahi-discover", "bssh", "bvnc", "lstopo",
          "nm-connection-editor", "xdg-desktop-portal-gtk", "cmake-gui", "electron", "jconsole", "jshell", "vim",
          "nvim", "htop", "btop", "org.freedesktop.IBus.Setup", "ibus-setup", "rofi", "rofi-theme-selector",
          "uxterm", "xterm", "assistant", "designer", "linguist", "qdbusviewer", "gvim", "stoken-gui",
          "stoken-gui-small"}
DEFAULT_APP_CATEGORIES = {
    "browser": ["x-scheme-handler/http", "x-scheme-handler/https", "text/html", "application/xhtml+xml"],
    "video": ["video/mp4", "video/x-matroska", "video/webm", "video/quicktime", "video/x-msvideo"],
    "pdf": ["application/pdf"],
    "email": ["x-scheme-handler/mailto"],
}


def _run(*cmd: str, timeout: float = 30) -> tuple[int, str, str]:
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return result.returncode, result.stdout, result.stderr
    except (OSError, subprocess.TimeoutExpired) as e:
        return 127, "", str(e)


def protected_packages() -> set[str]:
    try:
        extra = {line.strip() for line in ALBA_PACKAGES.read_text().splitlines()
                 if line.strip() and not line.startswith("#")}
    except OSError:
        extra = set()
    return PROTECTED | extra


_owner_cache: dict[str, str | None] = {}


def _owner(path: Path) -> str | None:
    key = str(path)
    if key not in _owner_cache:
        code, out, _ = _run("pacman", "-Qqo", key, timeout=10)
        _owner_cache[key] = out.strip().splitlines()[0] if code == 0 and out.strip() else None
    return _owner_cache[key]


def _package_info(packages: list[str]) -> dict[str, tuple[str, int]]:
    """Version and installed size of each package (pacman -Qi)."""
    if not packages:
        return {}
    _code, out, _ = _run("pacman", "-Qi", *packages, timeout=30)
    info: dict[str, tuple[str, int]] = {}
    units = {"B": 1, "KiB": 1024, "MiB": 1024 ** 2, "GiB": 1024 ** 3}
    current, version = None, ""
    for line in out.splitlines():
        if line.startswith("Name"):
            current = line.split(":", 1)[1].strip()
        elif line.startswith("Version") and current:
            version = line.split(":", 1)[1].strip()
        elif line.startswith("Installed Size") and current:
            m = re.search(r"([\d.,]+)\s*(B|KiB|MiB|GiB)", line)
            info[current] = (version, int(float(m.group(1).replace(",", ".")) * units[m.group(2)]) if m else 0)
    return info


def _flatpak_size(text: str) -> int:
    m = re.search(r"([\d.,]+)\s*(kB|MB|GB|bytes)", text or "")
    if not m:
        return 0
    factor = {"bytes": 1, "kB": 1000, "MB": 1000 ** 2, "GB": 1000 ** 3}[m.group(2)]
    return int(float(m.group(1).replace(",", ".")) * factor)


def installed_apps() -> list[dict]:
    protected = protected_packages()
    candidates = []
    seen = set()
    for folder in SYSTEM_APP_DIRS:
        if not folder.is_dir():
            continue
        for path in sorted(folder.glob("*.desktop")):
            if path.stem in HIDDEN or path.stem.startswith("org.alba.") or path.name in seen:
                continue
            entry = desktop_entries.read(path)
            if not entry or entry["hidden"] or entry["terminal"]:
                continue
            seen.add(path.name)
            candidates.append((path, entry))
    owners = {path: _owner(path) for path, _ in candidates}
    info = _package_info(sorted({p for p in owners.values() if p}))
    by_package: dict[str, dict] = {}
    apps = []
    for path, entry in candidates:
        package = owners.get(path)
        if package and package in by_package:
            continue  # a package with several launchers is listed once
        version, size = info.get(package, ("", 0)) if package else ("", 0)
        reason = "part_of_alba" if package in protected else (None if package else "not_from_package")
        item = {"id": path.stem, "desktop": path.name, "name": entry["name"], "icon": entry["icon"],
                "source": "system", "package": package, "version": version, "size": size,
                "protected": not package or package in protected, "protected_reason": reason}
        apps.append(item)
        if package:
            by_package[package] = item
    for app in store.installed():
        apps.append({"id": app["id"], "desktop": f"{app['id']}.desktop", "name": app["name"], "icon": app["id"],
                     "source": "store", "package": app["id"], "version": app.get("version", ""),
                     "size": _flatpak_size(app.get("size", "")), "protected": False, "protected_reason": None})
    apps.sort(key=lambda a: a["name"].casefold())
    return apps


@route("GET", "/api/apps")
def list_apps(_query, _body):
    return {"apps": installed_apps(), "tasks": store.tasks()}


@route("POST", "/api/apps/uninstall")
def uninstall(_query, body):
    source, package, name = body.get("source"), str(body.get("package") or ""), str(body.get("name") or "")
    if source == "store":
        result = store.remove(package, name)
    elif source == "system" and package:
        # A system program: confirm it is you (like macOS asks for the password to delete system apps)
        auth.require_password(str(body.get("password", "")))
        if package in protected_packages():
            raise forbidden("package_protected", package=package)
        admin.run("remove-package", package, timeout=600)
        _owner_cache.clear()
        result = {"ok": True}
    else:
        raise bad_request("cannot_uninstall")
    events.publish({"type": "apps_changed"})
    return result


# ---------------------------------------------------------------------------- default apps
def _mimeapps() -> configparser.RawConfigParser:
    parser = configparser.RawConfigParser(strict=False, interpolation=None)
    parser.optionxform = str  # MIME types are case-sensitive
    for path in (Path("/etc/xdg/mimeapps.list"), MIMEAPPS):
        try:
            parser.read(path, encoding="utf-8")
        except (configparser.Error, UnicodeDecodeError):
            pass
    return parser


def default_apps() -> dict:
    all_apps: dict[str, dict] = {}
    for folder in desktop_entries.application_dirs():
        if not folder.is_dir():
            continue
        for path in folder.glob("*.desktop"):
            if path.name in all_apps:
                continue
            entry = desktop_entries.read(path)
            if entry and not entry["hidden"]:
                all_apps[path.name] = entry
    parser = _mimeapps()
    result = {}
    for category, types in DEFAULT_APP_CATEGORIES.items():
        options = sorted(({"desktop": name, "name": e["name"], "icon": e["icon"]} for name, e in all_apps.items()
                          if any(t in e["mime_types"] for t in types)), key=lambda o: o["name"].casefold())
        current = None
        if parser.has_section("Default Applications"):
            value = parser.get("Default Applications", types[0], fallback="")
            current = next((v for v in value.split(";") if v and v in all_apps), None)
        if not current and options:
            current = options[0]["desktop"]
        result[category] = {"current": current, "options": options}
    return result


@route("GET", "/api/apps/defaults")
def get_defaults(_query, _body):
    return default_apps()


@route("POST", "/api/apps/defaults")
def set_default(_query, body):
    category, desktop = str(body.get("category", "")), str(body.get("desktop", ""))
    types = DEFAULT_APP_CATEGORIES.get(category)
    if not types or not re.fullmatch(r"[\w.\-]+\.desktop", desktop):
        raise bad_request("invalid_choice")
    parser = configparser.RawConfigParser(strict=False, interpolation=None)
    parser.optionxform = str
    try:
        parser.read(MIMEAPPS, encoding="utf-8")
    except (configparser.Error, UnicodeDecodeError):
        pass
    if not parser.has_section("Default Applications"):
        parser.add_section("Default Applications")
    for t in types:
        parser.set("Default Applications", t, desktop)
    MIMEAPPS.parent.mkdir(parents=True, exist_ok=True)
    with MIMEAPPS.open("w", encoding="utf-8") as f:
        parser.write(f, space_around_delimiters=False)
    return default_apps()


# ---------------------------------------------------------------------------- open at login
def _autostart_file(app_id: str) -> Path:
    return AUTOSTART_DIR / f"alba-{re.sub(r'[^\w.-]', '_', app_id)}.desktop"


def autostart() -> dict:
    enabled = {p.stem.removeprefix("alba-") for p in AUTOSTART_DIR.glob("alba-*.desktop")} \
        if AUTOSTART_DIR.is_dir() else set()
    items = [{"id": f"alba.{a}", "alba_app": a, "enabled": f"alba.{a}" in enabled}
             for a in ALBA_APPS if a != "settings"]
    for app in installed_apps():
        app_id = app["desktop"].removesuffix(".desktop")
        items.append({"id": app_id, "name": app["name"], "icon": app["icon"], "enabled": app_id in enabled})
    return {"apps": items}


@route("GET", "/api/apps/autostart")
def get_autostart(_query, _body):
    return autostart()


@route("POST", "/api/apps/autostart")
def set_autostart(_query, body):
    app_id, enabled = str(body.get("id", "")), bool(body.get("enabled"))
    if not re.fullmatch(r"[\w.\-]+", app_id):
        raise bad_request("invalid_app_id")
    path = _autostart_file(app_id)
    if not enabled:
        path.unlink(missing_ok=True)
        return autostart()
    AUTOSTART_DIR.mkdir(parents=True, exist_ok=True)
    if app_id.startswith("alba."):
        app = app_id.removeprefix("alba.")
        if app not in ALBA_APPS:
            raise bad_request("invalid_app_id")
        name, command = app, f"alba-app {app}"
    else:
        source = desktop_entries.find(f"{app_id}.desktop")
        entry = desktop_entries.read(source) if source else None
        if not entry:
            raise not_found("app_not_found")
        name, command = entry["name"], re.sub(r"\s%[fFuUdDnNickvm]", "", entry["exec"]).strip()
    path.write_text(f"[Desktop Entry]\nType=Application\nName={name}\nExec={command}\nX-Alba-Autostart=true\n",
                    "utf-8")
    return autostart()


# ---------------------------------------------------------------------------- system updates
_pending = {"time": 0.0, "value": None}


def pending_system_updates(force: bool = False) -> dict:
    """System packages with a new version (checkupdates does not need administrator rights)."""
    if not force and _pending["value"] is not None and time.time() - _pending["time"] < 20 * 60:
        return _pending["value"]
    if not shutil.which("checkupdates"):
        value: dict = {"pending": None, "packages": []}
    else:
        code, out, _ = _run("checkupdates", timeout=120)
        # checkupdates: 0 = updates available, 2 = none, 1 = error (e.g. offline)
        if code == 1:
            value = {"pending": None, "packages": [], "error": "check_failed"}
        else:
            packages = [line.split()[0] for line in out.splitlines() if line.strip()]
            value = {"pending": len(packages), "packages": packages[:80],
                     "kernel": any(p in ("linux", "linux-lts", "linux-zen") for p in packages)}
    _pending.update(time=time.time(), value=value)
    return value


def reboot_required() -> bool:
    import os
    return not Path(f"/usr/lib/modules/{os.uname().release}").is_dir()
