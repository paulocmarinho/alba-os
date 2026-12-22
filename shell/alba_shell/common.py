"""Shared pieces of Alba's shell and apps: WebKit pages connected to the system server.

Every visible part of Alba (menu bar, dock, wallpaper, panels and each app) is a page of the
web interface (web/) opened in a WebKitGTK view with no browser around it. The page talks to
the process that owns it through window.webkit.messageHandlers.alba and receives messages
through window.__alba.receive(...). Every message is a JSON object with a ``type`` field.
"""
from __future__ import annotations

import glob
import json
import os
import shutil
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Gdk", "4.0")
gi.require_version("WebKit", "6.0")
from gi.repository import Gdk, Gio, GLib, Gtk, WebKit  # noqa: E402

SERVER_URL = os.environ.get("ALBA_URL", "http://127.0.0.1:7070").rstrip("/")
TOKEN = os.environ.get("ALBA_TOKEN", "")
SETTINGS_FILE = Path.home() / ".config" / "alba" / "settings.json"
NO_GPU = os.environ.get("ALBA_NO_GPU", "1" if not glob.glob("/dev/dri/renderD*") else "0") == "1"

# Default size of each of Alba's apps (interface points, before scaling).
APPS = {
    "files": {"width": 1080, "height": 680, "single": False},
    "terminal": {"width": 860, "height": 540, "single": False},
    "notes": {"width": 760, "height": 560, "single": False},
    "viewer": {"width": 900, "height": 640, "single": False},
    "settings": {"width": 900, "height": 620, "single": True},
    "music": {"width": 1120, "height": 720, "single": True, "frameless": True},
    "monitor": {"width": 980, "height": 660, "single": True},
    "store": {"width": 1100, "height": 720, "single": True},
    "installer": {"width": 900, "height": 640, "single": True},
}


# Window titles before the page sets its own (the page follows the user's language too).
APP_NAMES = {
    "pt-BR": {"files": "Arquivos", "terminal": "Terminal", "notes": "Notas", "viewer": "Visualizador",
              "settings": "Ajustes", "music": "Sleeve", "monitor": "Monitor de Atividade", "store": "Alba Store",
              "installer": "Instalar o Alba OS"},
    "en": {"files": "Files", "terminal": "Terminal", "notes": "Notes", "viewer": "Viewer", "settings": "Settings",
           "music": "Sleeve", "monitor": "Activity Monitor", "store": "Alba Store", "installer": "Install Alba OS"},
}


def app_name(app: str) -> str:
    return APP_NAMES.get(language(), APP_NAMES["pt-BR"]).get(app, app)


def load_settings() -> dict:
    try:
        return json.loads(SETTINGS_FILE.read_text("utf-8"))
    except (OSError, ValueError):
        return {}


def language() -> str:
    return load_settings().get("language") or os.environ.get("ALBA_LANGUAGE") or "pt-BR"


def scale() -> float:
    try:
        value = float(load_settings().get("scale", 1.25))
    except (TypeError, ValueError):
        value = 1.25
    return value if value in (1.0, 1.25, 1.5) else 1.25


def transparent_windows() -> None:
    css = Gtk.CssProvider()
    css.load_from_string("window, window.background { background: transparent; box-shadow: none; }")
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)


def clean_env() -> dict:
    """Environment for programs started by the shell, without the layer-shell library the shell
    preloads: in a GTK3 program such as Firefox it makes the program crash on start."""
    env = dict(os.environ)
    rest = [p for p in env.get("LD_PRELOAD", "").split(":") if p and "layer-shell" not in p]
    if rest:
        env["LD_PRELOAD"] = ":".join(rest)
    else:
        env.pop("LD_PRELOAD", None)
    return env


def open_app(app: str, props: dict | None = None) -> None:
    """Open (or bring to front) one of Alba's apps in its own process."""
    if app not in APPS:
        return
    command = shutil.which("alba-app") or "/usr/bin/alba-app"
    subprocess.Popen(["bash", command, app, json.dumps(props or {}, ensure_ascii=False)], start_new_session=True,
                     env=clean_env(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def launch_desktop(desktop_id: str) -> bool:
    """Start an installed program from its .desktop file (e.g. firefox.desktop, or a full path)."""
    try:
        info = (Gio.DesktopAppInfo.new_from_filename(desktop_id) if desktop_id.startswith("/")
                else Gio.DesktopAppInfo.new(desktop_id))
    except TypeError:
        info = None
    if info is None:
        return False
    context = Gdk.Display.get_default().get_app_launch_context()
    if "LD_PRELOAD" in os.environ:
        cleaned = clean_env().get("LD_PRELOAD")
        if cleaned:
            context.setenv("LD_PRELOAD", cleaned)
        else:
            context.unsetenv("LD_PRELOAD")
    try:
        ok = info.launch([], context)
    except GLib.Error as error:
        print(f"alba-shell: could not start {desktop_id}: {error.message}", file=sys.stderr, flush=True)
        return False
    print(f"alba-shell: starting {desktop_id}", file=sys.stderr, flush=True)
    return ok


def publish(event: dict, path: str = "/api/event") -> None:
    """Send an event to every part of Alba (through the server)."""
    try:
        request = urllib.request.Request(f"{SERVER_URL}{path}", data=json.dumps(event).encode(), method="POST",
                                         headers={"Content-Type": "application/json", "X-Alba-Token": TOKEN})
        urllib.request.urlopen(request, timeout=3).close()
    except OSError:
        pass


_languages_set = False


def _set_web_languages() -> None:
    """Pages (and apps inside them, such as Sleeve) follow the user's language."""
    global _languages_set
    if not _languages_set:
        _languages_set = True
        preferred = ["en-US", "en"] if language() == "en" else ["pt-BR", "pt", "en"]
        try:
            WebKit.WebContext.get_default().set_preferred_languages(preferred)
        except (AttributeError, TypeError):
            pass


class Page:
    """A page of Alba's interface in a WebKit view that does not look like a browser."""

    def __init__(self, query: dict, on_message, transparent: bool = True, load_now: bool = True):
        _set_web_languages()
        self.on_message = on_message
        self.ready = False
        self.queue: list[dict] = []
        manager = WebKit.UserContentManager()
        manager.register_script_message_handler("alba", None)
        manager.connect("script-message-received::alba", self._received)
        self.view = WebKit.WebView(user_content_manager=manager)
        settings = self.view.get_settings()
        debug = os.environ.get("ALBA_DEBUG") == "1"
        settings.set_enable_developer_extras(debug)
        settings.set_enable_write_console_messages_to_stdout(debug)
        settings.set_enable_back_forward_navigation_gestures(False)
        settings.set_media_playback_requires_user_gesture(False)
        settings.set_javascript_can_access_clipboard(True)
        settings.set_enable_smooth_scrolling(True)
        if NO_GPU:
            # Without a graphics card (e.g. Hyper-V) WebKit's accelerated drawing leaves parts of
            # the screen unpainted until the mouse passes over them. Draw directly, no layers.
            settings.set_hardware_acceleration_policy(WebKit.HardwareAccelerationPolicy.NEVER)
        if transparent:
            self.view.set_background_color(Gdk.RGBA(0, 0, 0, 0))
        self.view.set_zoom_level(scale())
        self.view.connect("context-menu", lambda *_a: True)  # no browser menu
        self.view.connect("decide-policy", self._policy)
        self.view.connect("web-process-terminated", lambda *_a: GLib.timeout_add(800, self._reload))
        params = urllib.parse.urlencode({"t": TOKEN, "shell": "1", **query})
        self.url = f"{SERVER_URL}/?{params}"
        self.loaded = False
        if load_now:
            self.load()

    def load(self):
        """Load the page (in layers, only once the window has a size: at 0x0 WebKit never recovers)."""
        if not self.loaded:
            self.loaded = True
            self.view.load_uri(self.url)
        return False

    def _reload(self):
        self.view.load_uri(self.url)
        return False

    def _policy(self, _view, decision, kind):
        if kind in (WebKit.PolicyDecisionType.NAVIGATION_ACTION, WebKit.PolicyDecisionType.NEW_WINDOW_ACTION):
            uri = decision.get_navigation_action().get_request().get_uri() or ""
            if not uri.startswith(SERVER_URL) and not uri.startswith("about:"):
                decision.ignore()
                if uri.startswith(("http://", "https://")):
                    # web links open in the browser (without the layer-shell library, which crashes Firefox)
                    context = Gdk.Display.get_default().get_app_launch_context()
                    context.unsetenv("LD_PRELOAD")
                    Gio.AppInfo.launch_default_for_uri(uri, context)
                return True
        return False

    def _received(self, _manager, value):
        try:
            data = json.loads(value.to_json(0))
        except (ValueError, AttributeError):
            return
        if data.get("type") == "ready":
            self.ready = True
            for message in self.queue:
                self.send(message)
            self.queue.clear()
        self.on_message(data)

    def send(self, message: dict) -> None:
        if not self.ready:
            self.queue.append(message)
            return
        js = f"window.__alba && window.__alba.receive({json.dumps(message, ensure_ascii=False)})"
        self.view.evaluate_javascript(js, -1, None, None, None, None, None)

    def set_scale(self, value: float) -> None:
        self.view.set_zoom_level(value)
