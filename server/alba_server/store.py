"""Alba Store: Flathub apps installed for the user's account (flatpak --user).

No password and no changes to the system: every app runs sandboxed and lives in
~/.local/share/flatpak. Catalogue, search, icons and screenshots come from Flathub's public API.
The curated storefront (section titles, short descriptions) is translated by the interface; the
server only says which apps go where.
"""

from __future__ import annotations

import json
import os
import pty
import re
import shutil
import subprocess
import threading
import time
import urllib.parse
import urllib.request

from . import events
from .errors import ApiError, bad_request, not_found
from .http import route
from .paths import CACHE_DIR

API = "https://flathub.org/api/v2"
REMOTE = "flathub"
REMOTE_URL = "https://dl.flathub.org/repo/flathub.flatpakrepo"
CACHE = CACHE_DIR / "store"

STOREFRONT = {
    "featured": "com.spotify.Client",
    "sections": [
        {"id": "music_video", "apps": ["com.spotify.Client", "org.videolan.VLC", "com.obsproject.Studio",
                                       "org.audacityteam.Audacity", "io.github.celluloid_player.Celluloid",
                                       "org.kde.kdenlive"]},
        {"id": "chat_browse", "apps": ["com.discordapp.Discord", "com.google.Chrome", "org.telegram.desktop",
                                       "com.brave.Browser", "org.mozilla.Thunderbird", "us.zoom.Zoom"]},
        {"id": "games", "apps": ["com.valvesoftware.Steam", "com.heroicgameslauncher.hgl", "net.lutris.Lutris",
                                 "org.prismlauncher.PrismLauncher", "org.libretro.RetroArch", "com.usebottles.bottles"]},
        {"id": "work", "apps": ["org.libreoffice.LibreOffice", "com.visualstudio.code", "md.obsidian.Obsidian",
                                "com.slack.Slack", "org.onlyoffice.desktopeditors", "com.github.johnfactotum.Foliate"]},
        {"id": "create", "apps": ["org.gimp.GIMP", "org.inkscape.Inkscape", "org.blender.Blender", "org.kde.krita",
                                  "com.github.PintaProject.Pinta", "org.darktable.Darktable"]},
    ],
}

_tasks: dict[str, dict] = {}
_lock = threading.Lock()


def _unreachable() -> ApiError:
    return ApiError(502, "store_unreachable")


# ---------------------------------------------------------------------------- Flathub API (cached)
def _fetch(url: str, body: dict | None = None, max_age: int = 6 * 3600):
    CACHE.mkdir(parents=True, exist_ok=True)
    key = re.sub(r"[^\w.-]", "_", url + (json.dumps(body, sort_keys=True) if body else ""))[-180:]
    cached = CACHE / f"{key}.json"
    try:
        if time.time() - cached.stat().st_mtime < max_age:
            return json.loads(cached.read_text("utf-8"))
    except (OSError, ValueError):
        pass
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(url, data=data, method="POST" if data else "GET",
                                     headers={"User-Agent": "AlbaStore/1.0", "Accept": "application/json",
                                              **({"Content-Type": "application/json"} if data else {})})
    try:
        with urllib.request.urlopen(request, timeout=15) as r:
            result = json.loads(r.read().decode("utf-8"))
    except Exception as e:  # noqa: BLE001 - offline: fall back to the cached copy, even if old
        try:
            return json.loads(cached.read_text("utf-8"))
        except (OSError, ValueError):
            raise _unreachable() from e
    try:
        cached.write_text(json.dumps(result), "utf-8")
    except OSError:
        pass
    return result


def _icon(data: dict) -> str | None:
    icon = data.get("icon")
    if isinstance(icon, str) and icon:
        return icon
    return next((i["url"] for i in data.get("icons") or [] if isinstance(i, dict) and i.get("url")), None)


def _screenshots(data: dict) -> list[str]:
    """One image per screenshot: the largest up to ~1300 px wide.
    Flathub sends "sizes" as a list of {src, width, height} (it used to be a dict)."""
    urls = []
    for shot in data.get("screenshots") or []:
        sizes = shot.get("sizes") if isinstance(shot, dict) else None
        options: list[tuple[int, str]] = []
        if isinstance(sizes, list):
            for s in sizes:
                if isinstance(s, dict) and s.get("src"):
                    try:
                        options.append((int(s.get("width") or 0), s["src"]))
                    except ValueError:
                        options.append((0, s["src"]))
        elif isinstance(sizes, dict):
            for k, u in sizes.items():
                try:
                    options.append((int(str(k).split("x")[0]), u))
                except ValueError:
                    options.append((0, u))
        if options:
            options.sort()
            good = [u for width, u in options if 0 < width <= 1300]
            urls.append(good[-1] if good else options[0][1])
    return urls[:6]


def _plain_text(html: str) -> str:
    text = re.sub(r"</p>\s*", "\n\n", html or "")
    text = re.sub(r"<li>", "• ", text)
    text = re.sub(r"</li>\s*", "\n", text)
    text = re.sub(r"<[^>]+>", "", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def card(app_id: str) -> dict:
    """An app in the storefront: name, icon and one line of description."""
    try:
        data = _fetch(f"{API}/appstream/{urllib.parse.quote(app_id)}", max_age=24 * 3600)
    except ApiError:
        data = {}
    return {"id": app_id, "name": data.get("name") or app_id.split(".")[-1], "summary": data.get("summary") or "",
            "icon": _icon(data)}


def details(app_id: str) -> dict:
    data = _fetch(f"{API}/appstream/{urllib.parse.quote(app_id)}", max_age=24 * 3600)
    if not data or not data.get("name"):
        raise not_found("app_not_on_flathub", app=app_id)
    try:
        summary = _fetch(f"{API}/summary/{urllib.parse.quote(app_id)}", max_age=24 * 3600)
    except ApiError:
        summary = {}
    version = next((r["version"] for r in data.get("releases") or [] if isinstance(r, dict) and r.get("version")), "")
    metadata = data.get("metadata") if isinstance(data.get("metadata"), dict) else {}
    return {
        "id": app_id,
        "name": data.get("name"),
        "summary": data.get("summary") or "",
        "description": _plain_text(data.get("description") or ""),
        "icon": _icon(data),
        "screenshots": _screenshots(data),
        "developer": data.get("developer_name") or "",
        "version": version,
        "license": data.get("project_license") or "",
        "website": (data.get("urls") or {}).get("homepage") if isinstance(data.get("urls"), dict) else "",
        "verified": str(metadata.get("flathub::verification::verified")).lower() == "true",
        "download_size": summary.get("download_size") if isinstance(summary, dict) else None,
        "installed_size": summary.get("installed_size") if isinstance(summary, dict) else None,
        "installed": app_id in installed_ids(),
    }


def storefront() -> dict:
    ids = {STOREFRONT["featured"]} | {a for s in STOREFRONT["sections"] for a in s["apps"]}
    cards: dict[str, dict] = {}
    threads = [threading.Thread(target=lambda i=i: cards.__setitem__(i, card(i))) for i in ids]
    for t in threads:
        t.start()
    for t in threads:
        t.join(20)
    installed = installed_ids()

    def with_state(app_id: str) -> dict:
        c = dict(cards.get(app_id) or {"id": app_id, "name": app_id, "summary": "", "icon": None})
        c["installed"] = app_id in installed
        return c

    return {"featured": with_state(STOREFRONT["featured"]),
            "sections": [{"id": s["id"], "apps": [with_state(a) for a in s["apps"]]} for s in STOREFRONT["sections"]]}


def search(term: str) -> list[dict]:
    term = (term or "").strip()
    if not term:
        return []
    result = _fetch(f"{API}/search", {"query": term, "filters": []}, max_age=3600)
    hits = result.get("hits") if isinstance(result, dict) else result
    installed = installed_ids()
    found = []
    for hit in hits or []:
        if not isinstance(hit, dict):
            continue
        app_id = hit.get("app_id") or hit.get("id")
        if not app_id or hit.get("type") not in (None, "desktop-application", "desktop", "console-application"):
            continue
        found.append({"id": app_id, "name": hit.get("name") or app_id, "summary": hit.get("summary") or "",
                      "icon": hit.get("icon"), "installed": app_id in installed})
    return found[:40]


# ---------------------------------------------------------------------------- flatpak
def _flatpak() -> str:
    path = shutil.which("flatpak")
    if not path:
        raise ApiError(500, "flatpak_missing")
    return path


def _ensure_remote() -> None:
    result = subprocess.run([_flatpak(), "remote-add", "--user", "--if-not-exists", REMOTE, REMOTE_URL],
                            capture_output=True, text=True, timeout=120)
    if result.returncode != 0:
        raise _unreachable()


def installed() -> list[dict]:
    if not shutil.which("flatpak"):
        return []
    result = subprocess.run(["flatpak", "list", "--user", "--app", "--columns=application,name,version,size"],
                            capture_output=True, text=True, timeout=30)
    apps = []
    for line in result.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) >= 2 and parts[0]:
            apps.append({"id": parts[0], "name": parts[1], "version": parts[2] if len(parts) > 2 else "",
                         "size": parts[3] if len(parts) > 3 else ""})
    return apps


def installed_ids() -> set[str]:
    return {a["id"] for a in installed()}


def pending_updates() -> list[str]:
    if not shutil.which("flatpak"):
        return []
    result = subprocess.run(["flatpak", "remote-ls", "--user", "--updates", "--app", "--columns=application"],
                            capture_output=True, text=True, timeout=120)
    return [line.strip() for line in result.stdout.splitlines() if line.strip()]


def tasks() -> dict:
    with _lock:
        return {k: dict(v) for k, v in _tasks.items()}


def _run_task(key: str, action: str, command: list[str], name: str) -> None:
    """Run flatpak and follow its progress (flatpak redraws the % on the same line with \\r).

    Task state: preparing → downloading → installing / updating / removing → done | error."""
    from . import notifications
    with _lock:
        _tasks[key] = {"action": action, "progress": 0, "state": "running", "step": "preparing", "name": name}
    events.publish({"type": "store", "tasks": tasks()})
    last_publish = 0.0
    try:
        if action in ("install", "update"):
            _ensure_remote()
        master, slave = pty.openpty()
        proc = subprocess.Popen(command, stdout=slave, stderr=slave, stdin=subprocess.DEVNULL, close_fds=True,
                                env={**os.environ, "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8"})
        os.close(slave)
        rest, log = b"", []
        while True:
            try:
                chunk = os.read(master, 4096)
            except OSError:
                break
            if not chunk:
                break
            rest += chunk
            lines = re.split(rb"[\r\n]", rest)
            rest = lines.pop()
            for raw in lines:
                text = re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", raw.decode("utf-8", "replace")).strip()
                if not text:
                    continue
                log.append(text)
                percents = re.findall(r"(\d{1,3})%", text)
                with _lock:
                    task = _tasks[key]
                    if percents:
                        task["progress"] = max(task["progress"], min(99, int(percents[-1])))
                    if "Installing" in text:
                        task["step"] = "installing"
                    elif "Updating" in text:
                        task["step"] = "updating"
                    elif "Uninstalling" in text:
                        task["step"] = "removing"
                    elif percents:
                        task["step"] = "downloading"
            if time.monotonic() - last_publish > 0.5:
                last_publish = time.monotonic()
                events.publish({"type": "store", "tasks": tasks()})
        os.close(master)
        if proc.wait() != 0:
            error = next((line for line in reversed(log) if line.lower().startswith("error")), "")
            raise ApiError(500, "flatpak_failed", error.replace("error:", "").strip())
        with _lock:
            _tasks[key].update(state="done", step="done", progress=100)
        notifications.notify("store", "", "", {"desktop": f"{key}.desktop"} if action == "install" else {"app": "store"},
                             key=f"store.{action}_done", params={"name": name})
        events.publish({"type": "apps_changed"})
    except Exception as e:  # noqa: BLE001 - reported to the user through the task and a notification
        detail = e.message if isinstance(e, ApiError) else str(e)
        with _lock:
            _tasks[key].update(state="error", step="error", error=detail[:200])
        notifications.notify("store", "", "", {"app": "store"}, key=f"store.{action}_failed", params={"name": name})
    finally:
        events.publish({"type": "store", "tasks": tasks()})
        threading.Timer(8, _forget, args=(key,)).start()


def _forget(key: str) -> None:
    with _lock:
        if _tasks.get(key, {}).get("state") != "running":
            _tasks.pop(key, None)


def _start(key: str, action: str, command: list[str], name: str) -> None:
    with _lock:
        if key in _tasks and _tasks[key]["state"] == "running":
            return
    threading.Thread(target=_run_task, args=(key, action, command, name), daemon=True).start()


def _valid_id(app_id: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_.\-]{3,128}", app_id or "") or app_id.count(".") < 2:
        raise bad_request("invalid_app_id")
    return app_id


def install(app_id: str, name: str = "") -> dict:
    app_id = _valid_id(app_id)
    _start(app_id, "install", [_flatpak(), "install", "--user", "-y", "--noninteractive", REMOTE, app_id],
           name or app_id)
    return {"ok": True}


def remove(app_id: str, name: str = "") -> dict:
    app_id = _valid_id(app_id)
    _start(app_id, "remove", [_flatpak(), "uninstall", "--user", "-y", "--noninteractive", app_id], name or app_id)
    return {"ok": True}


def update_all() -> dict:
    _start("*", "update", [_flatpak(), "update", "--user", "-y", "--noninteractive"], "")
    return {"ok": True}


route("GET", "/api/store")(lambda q, b: storefront())
route("GET", "/api/store/search")(lambda q, b: {"apps": search(q.get("q", ""))})
route("GET", "/api/store/app")(lambda q, b: details(q.get("id", "")))
route("GET", "/api/store/installed")(lambda q, b: {"apps": installed(), "tasks": tasks()})
route("GET", "/api/store/updates")(lambda q, b: {"apps": pending_updates()})
route("GET", "/api/store/tasks")(lambda q, b: tasks())
route("POST", "/api/store/install")(lambda q, b: install(str(b.get("id", "")), str(b.get("name", ""))))
route("POST", "/api/store/remove")(lambda q, b: remove(str(b.get("id", "")), str(b.get("name", ""))))
route("POST", "/api/store/update")(lambda q, b: update_all())
