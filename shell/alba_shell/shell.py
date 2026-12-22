"""Alba's shell: the wallpaper, the menu bar, the dock and the panels, as compositor layers.

Runs inside labwc (the window manager). Programs (Alba's apps, Firefox, etc.) are ordinary
windows; the shell draws around them and keeps the dock up to date with the open windows.

Surfaces: ``wallpaper`` (background layer, also the desktop icons), ``bar`` (menu bar), ``dock``
and ``overlay`` (panels, Launchpad, search, Alt+Tab switcher, toasts and the lock screen).

Messages from the pages (``type``): ready, open, launch, launchpad, search, switcher,
switcher_go, activate_app, item, window, panel, dialog, close_overlay, lock, unlocked,
unlock_test, toast_region, dock_region, scale, dock_menu.
Messages to the pages: windows, mode, panel, apps, switcher_list, switcher_move,
switcher_choose, dock_menu.
"""
from __future__ import annotations

import base64
import os
import sys
import threading
import time
from pathlib import Path

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Gdk", "4.0")
gi.require_version("Gtk4LayerShell", "1.0")
gi.require_foreign("cairo")
import cairo  # noqa: E402
from gi.repository import Gdk, Gio, GLib, Gtk  # noqa: E402
from gi.repository import Gtk4LayerShell as LayerShell  # noqa: E402

from . import window_theme  # noqa: E402
from .common import (APPS, Page, app_name, language, launch_desktop, load_settings, open_app, publish,  # noqa: E402
                     scale, transparent_windows)

LIVE = Path("/run/archiso").is_dir()
DEBUG = os.environ.get("ALBA_DEBUG") == "1"
# Programs Arch installs as dependencies that make no sense in the Launchpad.
HIDDEN_FROM_LAUNCHPAD = {
    "foot", "footclient", "foot-server", "org.codeberg.dnkl.foot", "org.codeberg.dnkl.footclient",
    "org.codeberg.dnkl.foot-server", "qv4l2", "qvidcap", "avahi-discover", "bssh", "bvnc", "lstopo",
    "nm-connection-editor", "xdg-desktop-portal-gtk", "cmake-gui", "electron", "jconsole", "jshell",
    "vim", "nvim", "htop", "btop", "org.freedesktop.IBus.Setup", "ibus-setup", "rofi", "rofi-theme-selector",
    "uxterm", "xterm", "assistant", "designer", "linguist", "qdbusviewer", "stoken-gui", "stoken-gui-small",
}
# Apps pinned to the dock: the user reorders them by dragging and pins/unpins them with a right
# click (setting "dock"); without a choice, this list applies.
DEFAULT_DOCK = ["files", "music", "firefox.desktop", "terminal", "notes", "store", "settings"]
LAUNCHPAD_ALBA_APPS = ("files", "music", "terminal", "notes", "store", "monitor", "settings")

BAR_HEIGHT = 36
DOCK_HEIGHT = 124  # includes room for the tooltips above the icons
DOCK_RESERVED = 92  # what maximized windows leave free at the bottom
KEEP_UNLOCKED = Path.home() / ".cache" / "alba" / "keep-unlocked"


def pinned_items() -> list[dict]:
    ids = load_settings().get("dock")
    if not isinstance(ids, list):
        ids = DEFAULT_DOCK
    items = []
    for item_id in ids:
        if not isinstance(item_id, str):
            continue
        if item_id in APPS and item_id != "installer":
            items.append({"key": item_id, "kind": "alba", "app": item_id, "pin": item_id})
        elif item_id.endswith(".desktop"):
            items.append({"key": item_id, "kind": "external", "desktop": item_id, "pin": item_id})
    return items


class Surface:
    """A layer-shell window with one of Alba's pages inside."""

    def __init__(self, shell, name, layer, anchors, height=None, reserved=None,
                 keyboard=LayerShell.KeyboardMode.NONE):
        self.shell = shell
        self.name = name
        self.height = height
        self.reserved = reserved
        self.region = None
        self.clickable = True
        self.window = Gtk.Window(application=shell)
        LayerShell.init_for_window(self.window)
        LayerShell.set_namespace(self.window, f"alba-{name}")
        LayerShell.set_layer(self.window, layer)
        for edge in anchors:
            LayerShell.set_anchor(self.window, edge, True)
        LayerShell.set_keyboard_mode(self.window, keyboard)
        if reserved is None:
            LayerShell.set_exclusive_zone(self.window, -1)  # ignore the bar and dock: cover the whole screen
        self.page = Page({"surface": name}, lambda m: shell.on_message(self, m), load_now=False)
        self.window.set_child(self.page.view)
        self.window.connect("map", self._mapped)
        self.resize()

    def _mapped(self, *_a):
        GLib.idle_add(self._apply_region)
        try:
            renderer = self.window.get_renderer()
            print(f"alba-shell: renderer: {type(renderer).__name__}", file=sys.stderr, flush=True)
        except Exception:  # noqa: BLE001
            pass
        GLib.timeout_add(150, self._load_once_sized)

    def _load_once_sized(self):
        if self.page.view.get_width() > 0 and self.page.view.get_height() > 0:
            return self.page.load()
        return True  # try again until the window has a size

    def resize(self):
        z = scale()
        if self.height:
            self.window.set_default_size(-1, round(self.height * z))
            self.window.set_size_request(-1, round(self.height * z))
        if self.reserved:
            LayerShell.set_exclusive_zone(self.window, round(self.reserved * z))
        self.page.set_scale(z)

    def set_region(self, x, y, width, height):
        z = scale()
        self.region = (round(x * z), round(y * z), max(1, round(width * z)), max(1, round(height * z)))
        self._apply_region()

    def _apply_region(self):
        surface = self.window.get_surface()
        if surface is None:
            return False
        if not self.clickable:
            surface.set_input_region(cairo.Region())  # clicks pass through
        elif self.region is not None:
            surface.set_input_region(cairo.Region(cairo.RectangleInt(*self.region)))
        else:
            surface.set_input_region(None)
        return False

    def set_clickable(self, clickable: bool):
        self.clickable = clickable
        self._apply_region()

    def show(self):
        self.window.set_visible(True)

    def hide(self):
        self.window.set_visible(False)

    @property
    def visible(self):
        return self.window.get_visible()


class Shell(Gtk.Application):
    def __init__(self):
        super().__init__(application_id="org.alba.shell", flags=Gio.ApplicationFlags.NON_UNIQUE)
        self.windows = None
        self.reloaded = self._just_updated()
        self.locked = not LIVE and not self.reloaded
        self.panel = None
        self.overlay_active = False
        self.window_phase = None
        self.icons: dict[str, str | None] = {}
        self._last_panel, self._last_panel_time = None, 0
        self._switcher_ticks = 0
        self._switcher_hold = False
        self.connect("activate", self.on_activate)

    # ------------------------------------------------------------ setup
    @staticmethod
    def _just_updated() -> bool:
        """Shell restarted right after an update: stays unlocked, as it was."""
        try:
            recent = time.time() - KEEP_UNLOCKED.stat().st_mtime < 120
            KEEP_UNLOCKED.unlink()
            return recent
        except OSError:
            return False

    def start_autostart_apps(self):
        """Apps marked in Settings › Apps › "Open at login" (~/.config/autostart/alba-*.desktop)."""
        folder = Path.home() / ".config" / "autostart"
        for entry in sorted(folder.glob("alba-*.desktop")) if folder.is_dir() else []:
            try:
                info = Gio.DesktopAppInfo.new_from_filename(str(entry))
                if info is None:
                    continue
                command = info.get_commandline() or ""
                if command.startswith("alba-app "):
                    open_app(command.split()[1])
                else:
                    context = Gdk.Display.get_default().get_app_launch_context()
                    context.unsetenv("LD_PRELOAD")
                    info.launch([], context)
            except (GLib.Error, TypeError, IndexError) as error:
                print("alba-shell: could not start at login:", entry.name, error, file=sys.stderr, flush=True)
        return False

    def apply_window_theme(self):
        try:
            settings = load_settings()
            phase = (window_theme.phase_of_day(time.localtime().tm_hour)
                     if settings.get("daylight_glass", True) else "day")
            self.window_phase = phase
            window_theme.apply(scale(), settings.get("theme") == "dark", settings.get("accent"), phase, language())
        except Exception as error:  # noqa: BLE001
            print("alba-shell: window theme:", error, file=sys.stderr, flush=True)
        return False

    def watch_phase(self):
        """Window title bars change tint when the day changes phase (morning, afternoon…)."""
        try:
            if window_theme.phase_of_day(time.localtime().tm_hour) != self.window_phase:
                self.apply_window_theme()
        except Exception:  # noqa: BLE001
            pass
        return True

    def on_activate(self, _app):
        transparent_windows()
        if not LIVE:
            GLib.idle_add(self.apply_window_theme)
            GLib.timeout_add_seconds(60, self.watch_phase)
            if not self.reloaded:
                GLib.timeout_add(2500, self.start_autostart_apps)
        edge = LayerShell.Edge
        # The desktop takes the keyboard when clicked (rename, Delete, Ctrl+V on the icons).
        self.wallpaper = Surface(self, "wallpaper", LayerShell.Layer.BACKGROUND,
                                 [edge.TOP, edge.BOTTOM, edge.LEFT, edge.RIGHT],
                                 keyboard=LayerShell.KeyboardMode.NONE if LIVE else LayerShell.KeyboardMode.ON_DEMAND)
        self.bar = Surface(self, "bar", LayerShell.Layer.TOP, [edge.TOP, edge.LEFT, edge.RIGHT],
                           height=BAR_HEIGHT, reserved=BAR_HEIGHT)
        self.dock = Surface(self, "dock", LayerShell.Layer.TOP, [edge.BOTTOM, edge.LEFT, edge.RIGHT],
                            height=DOCK_HEIGHT, reserved=DOCK_RESERVED)
        self.overlay = Surface(self, "overlay", LayerShell.Layer.OVERLAY, [edge.TOP, edge.BOTTOM, edge.LEFT, edge.RIGHT],
                               keyboard=LayerShell.KeyboardMode.EXCLUSIVE)
        self.dock.set_region(0, 0, 1, 1)  # until the page says where the dock is
        # The overlay is always loaded (panels open instantly); with no panel, clicks pass through.
        self.overlay_active = self.locked
        self.overlay.clickable = self.locked
        if not self.locked:
            LayerShell.set_keyboard_mode(self.overlay.window, LayerShell.KeyboardMode.NONE)
        # While installing, the computer shows only the wallpaper and the installer.
        surfaces = (self.wallpaper,) if LIVE else (self.wallpaper, self.bar, self.dock, self.overlay)
        for surface in surfaces:
            surface.show()
        try:
            from .windows import WindowList
            self.windows = WindowList(self.windows_changed, self.rebuild_window_list)
        except Exception as error:  # noqa: BLE001
            print("alba-shell: no window list:", error, file=sys.stderr, flush=True)
        if not LIVE:
            try:
                from .notifications import NotificationServer
                self.notification_server = NotificationServer(self.notify)
            except Exception as error:  # noqa: BLE001
                print("alba-shell: no notification server:", error, file=sys.stderr, flush=True)
        if LIVE:
            GLib.timeout_add(1200, lambda: open_app("installer") and False)
            GLib.timeout_add_seconds(3, self.watch_installer)
        if DEBUG:
            def report():
                for s in (self.wallpaper, self.bar, self.dock, self.overlay):
                    print(f"[shell] {s.name}: visible={s.visible} {s.window.get_width()}x{s.window.get_height()} "
                          f"view={s.page.view.get_width()}x{s.page.view.get_height()} ready={s.page.ready}", flush=True)
                return True
            GLib.timeout_add_seconds(8, report)
        self.hold()

    # ------------------------------------------------------------ dock and bar
    def icon(self, desktop_id):
        if desktop_id in self.icons:
            return self.icons[desktop_id]
        path = None
        try:
            info = Gio.DesktopAppInfo.new(desktop_id)
            gicon = info.get_icon() if info else None
            if gicon is not None:
                theme = Gtk.IconTheme.get_for_display(Gdk.Display.get_default())
                paintable = theme.lookup_by_gicon(gicon, 128, 1, Gtk.TextDirection.LTR, 0)
                file = paintable.get_file() if paintable else None
                path = file.get_path() if file else None
        except (TypeError, GLib.Error):
            path = None
        url = None
        if path and os.path.isfile(path):
            mime = "image/svg+xml" if path.endswith(".svg") else "image/png"
            url = f"data:{mime};base64," + base64.b64encode(Path(path).read_bytes()).decode()
        self.icons[desktop_id] = url
        return url

    @staticmethod
    def _desktop_for(app_id):
        for candidate in (f"{app_id}.desktop", f"{app_id.lower()}.desktop"):
            try:
                if Gio.DesktopAppInfo.new(candidate):
                    return candidate
            except TypeError:
                continue
        return None

    @staticmethod
    def _display_name(desktop_id, fallback):
        try:
            info = Gio.DesktopAppInfo.new(desktop_id)
            return info.get_display_name() if info else fallback
        except TypeError:
            return fallback

    def state(self) -> dict:
        windows = self.windows.all() if self.windows else []
        items = []
        used = set()
        for pinned in pinned_items():
            item = dict(pinned)
            if pinned["kind"] == "alba":
                app_id = f"org.alba.{pinned['app']}"
                item["name"] = app_name(pinned["app"])
                mine = [w for w in windows if w["app"] == app_id]
            else:
                try:
                    info = Gio.DesktopAppInfo.new(pinned["desktop"])
                except TypeError:
                    info = None
                if info is None:
                    continue  # program not installed: leaves the dock
                item["name"] = info.get_display_name()
                item["icon"] = self.icon(pinned["desktop"])
                base = pinned["desktop"].removesuffix(".desktop").lower()
                mine = [w for w in windows if w["app"].lower() == base]
            item["windows"] = [w["id"] for w in mine]
            item["active"] = any(w["active"] for w in mine)
            used.update(item["windows"])
            items.append(item)
        # Open programs that are not pinned come after the pinned ones.
        extras: dict[str, dict] = {}
        for w in windows:
            if w["id"] in used:
                continue
            key = w["app"] or w["title"]
            if key.startswith("org.alba."):
                app = key.removeprefix("org.alba.")
                item = extras.setdefault(key, {"key": key, "kind": "alba", "app": app,
                                               "pin": app if app in APPS else None,
                                               "name": app_name(app), "windows": [], "active": False})
            else:
                desktop = self._desktop_for(w["app"]) if w["app"] else None
                name = self._display_name(desktop, w["title"] or w["app"]) if desktop else (w["title"] or w["app"])
                item = extras.setdefault(key, {"key": key, "kind": "external", "desktop": desktop, "pin": desktop,
                                               "name": name, "icon": self.icon(desktop) if desktop else None,
                                               "windows": [], "active": False})
            item["windows"].append(w["id"])
            item["active"] = item["active"] or w["active"]
        active = next((w for w in windows if w["active"]), None)
        active_name = None
        if active:
            for item in items + list(extras.values()):
                if active["id"] in item["windows"]:
                    active_name = item["name"]
        return {"type": "windows", "items": items, "extras": list(extras.values()), "live": LIVE,
                "active": {"title": active["title"], "app": active_name or active["app"]} if active else None}

    def rebuild_window_list(self):
        """Connect to the compositor's window list again (it sends every open window)."""
        from .windows import WindowList
        old = self.windows
        try:
            self.windows = WindowList(self.windows_changed, self.rebuild_window_list)
        except Exception as error:  # noqa: BLE001
            print("alba-shell: could not rebuild the window list:", error, file=sys.stderr, flush=True)
            return False
        if old:
            old.close_connection()
        self.windows_changed()
        return False

    # ------------------------------------------------------------ Alt+Tab
    def describe_window(self, w: dict) -> dict:
        app = w["app"] or ""
        if app.startswith("org.alba."):
            alba_app = app.removeprefix("org.alba.")
            return {"id": w["id"], "kind": "alba", "app": alba_app, "name": app_name(alba_app), "title": w["title"],
                    "minimized": w["minimized"]}
        desktop = self._desktop_for(app) if app else None
        name = self._display_name(desktop, w["title"] or app) if desktop else (w["title"] or app)
        return {"id": w["id"], "kind": "external", "name": name, "title": w["title"],
                "icon": self.icon(desktop) if desktop else None, "minimized": w["minimized"]}

    def switch_windows(self, direction: int):
        if LIVE or self.locked or not self.windows:
            return
        if self.overlay_active and self.panel == "switcher":
            self.overlay.page.send({"type": "switcher_move", "direction": direction})
            return
        recent = [self.describe_window(w) for w in self.windows.recent()]
        if len(recent) < 2:
            if recent:  # a single window: bring it to the front
                self.windows.activate(recent[0]["id"])
            return
        self.overlay.page.send({"type": "switcher_list", "windows": recent,
                                "selected": 1 if direction > 0 else len(recent) - 1})
        self.open_overlay("switcher")
        self._switcher_ticks = 0
        GLib.timeout_add(80, self._watch_alt)

    def _watch_alt(self):
        """Releasing Alt (or Super) chooses. The keyboard only reaches us while the overlay has focus."""
        if not (self.overlay_active and self.panel == "switcher") or self._switcher_hold:
            return False
        self._switcher_ticks += 1
        keyboard = Gdk.Display.get_default().get_default_seat().get_keyboard()
        modifiers = keyboard.get_modifier_state() if keyboard else 0
        holding = bool(modifiers & (Gdk.ModifierType.ALT_MASK | Gdk.ModifierType.SUPER_MASK))
        if not holding and self._switcher_ticks >= 3:
            self.overlay.page.send({"type": "switcher_choose"})
            return False
        return self._switcher_ticks < 600  # give up after ~50 s

    def watch_installer(self):
        """Installation mode: the installer is always open and in front."""
        windows = self.windows.all() if self.windows else []
        installer = [w for w in windows if w["app"] == "org.alba.installer"]
        if not installer:
            open_app("installer")
        else:
            for w in installer:
                if w["minimized"] or not w["active"]:
                    self.windows.activate(w["id"])
        return True

    def windows_changed(self):
        if LIVE:
            return
        state = self.state()
        self.bar.page.send(state)
        self.dock.page.send(state)

    def click_item(self, key):
        state = self.state()
        item = next((i for i in state["items"] + state["extras"] if i["key"] == key), None)
        if item is None:
            return
        if not item["windows"]:
            if item["kind"] == "alba":
                open_app(item["app"])
            elif item.get("desktop"):
                launch_desktop(item["desktop"])
            return
        if not self.windows:
            return
        data = [self.windows.windows[i] for i in item["windows"] if i in self.windows.windows]
        active = next((w for w in data if w["active"] and not w["minimized"]), None)
        if active:
            self.windows.minimize(active["id"])
        else:
            for w in data:
                self.windows.activate(w["id"])

    def notify(self, app, title, text, desktop=""):
        """A program's notification (D-Bus): goes to Alba's notification centre."""
        if not (title or text):
            return
        if desktop and not desktop.endswith(".desktop"):
            desktop += ".desktop"
        try:
            target = {"desktop": desktop} if desktop and Gio.DesktopAppInfo.new(desktop) else None
        except TypeError:
            target = None
        event = {"app": app, "title": title, "text": text, "open": target}
        threading.Thread(target=publish, args=(event, "/api/notifications"), daemon=True).start()

    # ------------------------------------------------------------ Launchpad
    def app_list(self) -> list[dict]:
        """Everything that can be opened: Alba's apps and installed programs (.desktop)."""
        apps = [{"key": a, "kind": "alba", "app": a, "name": app_name(a)} for a in LAUNCHPAD_ALBA_APPS]
        seen = set()
        for info in Gio.AppInfo.get_all():
            try:
                if not info.should_show() or not isinstance(info, Gio.DesktopAppInfo):
                    continue
                desktop_id = info.get_id() or ""
                if not desktop_id or desktop_id.startswith("org.alba.") or desktop_id in seen:
                    continue
                if desktop_id.removesuffix(".desktop") in HIDDEN_FROM_LAUNCHPAD:
                    continue  # technical utilities that come with the system
                if info.get_boolean("Terminal"):
                    continue  # terminal programs (htop, vim…) do not open on their own
                seen.add(desktop_id)
                keywords = " ".join(filter(None, [info.get_generic_name(), " ".join(info.get_keywords() or [])]))
                apps.append({"key": desktop_id, "kind": "external", "desktop": desktop_id,
                             "name": info.get_display_name() or desktop_id, "icon": self.icon(desktop_id),
                             "keywords": keywords})
            except (TypeError, GLib.Error):
                continue
        count = len(LAUNCHPAD_ALBA_APPS)
        return apps[:count] + sorted(apps[count:], key=lambda a: a["name"].casefold())

    def toggle_overlay_mode(self, mode):
        if LIVE or self.locked:
            return
        if self.overlay_active and self.panel == mode:
            self.close_overlay()
            return
        self.overlay.page.send({"type": "apps", "apps": self.app_list()})
        self.open_overlay(mode)

    # ------------------------------------------------------------ panels and lock screen
    def open_overlay(self, mode, which=None):
        self.panel = which if mode == "panel" else (mode if mode in ("launchpad", "switcher", "search") else None)
        self.overlay_active = True
        exclusive = mode in ("lock", "launchpad", "switcher", "search")
        LayerShell.set_keyboard_mode(self.overlay.window, LayerShell.KeyboardMode.EXCLUSIVE if exclusive
                                     else LayerShell.KeyboardMode.ON_DEMAND)
        self.overlay.page.send({"type": "mode", "mode": mode, "which": which})
        self.overlay.region = None  # the whole screen (a toast's area may be left over)
        self.overlay.set_clickable(True)
        self.bar.page.send({"type": "panel", "which": self.panel})

    def close_overlay(self):
        if self.locked:
            return
        self.panel = None
        self.overlay_active = False
        self.overlay.page.send({"type": "mode", "mode": None})
        self.overlay.region = None
        self.overlay.set_clickable(False)
        LayerShell.set_keyboard_mode(self.overlay.window, LayerShell.KeyboardMode.NONE)
        self.bar.page.send({"type": "panel", "which": None})

    # ------------------------------------------------------------ messages from the pages
    def on_message(self, source: Surface, m: dict):
        kind = m.get("type")
        if DEBUG:
            print(f"[shell] {source.name} → {m}", flush=True)
        if kind == "ready":
            if source in (self.bar, self.dock):
                source.page.send(self.state())
            if source is self.overlay:
                source.page.send({"type": "mode", "mode": "lock" if self.locked else None})
        elif kind == "open":
            self.close_overlay()
            open_app(str(m.get("app")), m.get("props") or {})
        elif kind == "launch":
            self.close_overlay()
            launch_desktop(str(m.get("desktop")))
        elif kind == "launchpad":
            self.toggle_overlay_mode("launchpad")
        elif kind == "search":
            self.toggle_overlay_mode("search")
        elif kind == "switcher":
            self._switcher_hold = bool(m.get("hold")) and DEBUG  # automated tests only
            self.switch_windows(-1 if m.get("direction") == -1 else 1)
        elif kind == "activate_app" and self.windows:
            for w in self.windows.all():
                if w["app"] == m.get("app"):
                    self.windows.activate(w["id"])
        elif kind == "switcher_go":
            self.close_overlay()
            if self.windows and m.get("id") is not None:
                self.windows.activate(m.get("id"))
        elif kind == "item":
            self.click_item(str(m.get("key")))
        elif kind == "window" and self.windows:
            actions = {"activate": self.windows.activate, "minimize": self.windows.minimize,
                       "close": self.windows.close}
            action = actions.get(m.get("action"))
            if action:
                action(m.get("id"))
        elif kind == "panel":
            which = m.get("which")
            now = GLib.get_monotonic_time()
            if self._last_panel == (which, source.name) and now - self._last_panel_time < 350_000:
                return  # double click / repeated event
            self._last_panel, self._last_panel_time = (which, source.name), now
            if self.overlay_active and self.panel == which:
                self.close_overlay()
            else:
                self.open_overlay("panel", which)
        elif kind == "dialog" and source is self.overlay and not self.locked:
            if m.get("open"):
                if not self.overlay_active:
                    self.open_overlay("panel", "dialog")
            elif self.overlay_active and self.panel == "dialog":
                self.close_overlay()
        elif kind == "close_overlay":
            self.close_overlay()
        elif kind == "lock" and not LIVE:
            self.locked = True
            self.open_overlay("lock")
        elif kind == "unlock_test" and DEBUG:
            self.locked = False  # automated tests only (no real keyboard)
            self.close_overlay()
        elif kind == "unlocked":
            self.locked = False
            self.close_overlay()
        elif kind == "toast_region" and source is self.overlay:
            if self.overlay_active:
                return
            region = m.get("region")
            if isinstance(region, dict):
                z = scale()
                self.overlay.region = (round(region["x"] * z), round(region["y"] * z),
                                       max(1, round(region["width"] * z)), max(1, round(region["height"] * z)))
                self.overlay.set_clickable(True)
            else:
                self.overlay.region = None
                self.overlay.set_clickable(False)
        elif kind == "dock_region" and source is self.dock:
            self.dock.set_region(m.get("x", 0), m.get("y", 0), m.get("width", 1), m.get("height", 1))
        elif kind == "scale":
            for surface in (self.wallpaper, self.bar, self.dock, self.overlay):
                surface.resize()
            self.apply_window_theme()
            self.windows_changed()  # the dock's list may have changed (pins, language)
        elif kind == "dock_menu":
            # Right click on a dock icon: the menu opens in the overlay (the dock surface is short).
            self.overlay.page.send({"type": "dock_menu", "item": m.get("item"), "x": m.get("x", 0)})
            self.open_overlay("panel", "dock")


def main():
    GLib.set_prgname("alba-shell")
    sys.exit(Shell().run([]))


if __name__ == "__main__":
    main()
