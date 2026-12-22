"""One of Alba's apps (Files, Terminal, Notes, Settings, Sleeve…) as a real window.

Usage: alba-app <app> [props-json]
Each app runs with its own id (org.alba.<app>), so the dock and the window manager see it as a
separate program. Opening a "single" app again (Settings, Sleeve) brings the existing window
to the front.

Messages from the page: title, close, force_close, minimize, maximize, move, resize, mini,
playing, open, launch, scale, publish. Message to the page: props.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from gi.repository import Gdk, Gio, GLib, Gtk

from .common import APPS, Page, app_name, launch_desktop, open_app, publish, scale

LIVE = Path("/run/archiso").is_dir()
EDGES = {
    "top": Gdk.SurfaceEdge.NORTH, "bottom": Gdk.SurfaceEdge.SOUTH, "left": Gdk.SurfaceEdge.WEST,
    "right": Gdk.SurfaceEdge.EAST, "topleft": Gdk.SurfaceEdge.NORTH_WEST, "topright": Gdk.SurfaceEdge.NORTH_EAST,
    "bottomleft": Gdk.SurfaceEdge.SOUTH_WEST, "bottomright": Gdk.SurfaceEdge.SOUTH_EAST,
}
_frameless_css_applied = False


def _frameless_css():
    global _frameless_css_applied
    if _frameless_css_applied:
        return
    _frameless_css_applied = True
    css = Gtk.CssProvider()
    css.load_from_string(
        "window.alba-frameless, window.alba-frameless.background, window.alba-frameless > * "
        "{ background: transparent; background-color: transparent; box-shadow: none; border: none; outline: none; }"
    )
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)


class AlbaApp(Gtk.Application):
    def __init__(self, app: str):
        super().__init__(application_id=f"org.alba.{app}", flags=Gio.ApplicationFlags.HANDLES_COMMAND_LINE)
        self.app = app
        self.spec = APPS[app]
        self.pages: dict[Gtk.Window, Page] = {}
        self.size_before_mini: dict[Gtk.Window, tuple[int, int]] = {}

    def do_command_line(self, command_line):
        args = command_line.get_arguments()
        try:
            props = json.loads(args[2]) if len(args) > 2 and args[2] else {}
        except ValueError:
            props = {}
        windows = list(self.pages)
        if windows and (self.spec["single"] or props.get("open")):
            window = windows[-1]
            if props:
                self.pages[window].send({"type": "props", "props": props})
            window.present()
            # The compositor does not let a window raise itself (protection against windows that
            # steal focus): the shell raises it, through the window list.
            publish({"type": "activate_app", "app": f"org.alba.{self.app}"})
        else:
            self.new_window(props)
        return 0

    def new_window(self, props: dict):
        z = scale()
        window = Gtk.ApplicationWindow(application=self, title=app_name(self.app))
        window.set_default_size(round(self.spec["width"] * z), round(self.spec["height"] * z))
        installing = self.app == "installer" and LIVE
        frameless = bool(self.spec.get("frameless")) or installing
        if frameless:
            window.set_decorated(False)
            # Without this GTK paints the window background white, and it shows in the rounded
            # corners of Sleeve and of the mini player.
            window.add_css_class("alba-frameless")
            _frameless_css()
        page = Page({"app": self.app, "props": json.dumps(props, ensure_ascii=False)},
                    lambda m: self.on_message(window, m), transparent=frameless)
        page.view.connect("notify::title", lambda v, _p: window.set_title(v.get_title() or app_name(self.app)))
        window.set_child(page.view)
        window.connect("close-request", self.on_close)
        self.pages[window] = page
        if installing:
            window.fullscreen()
        window.present()

    def on_close(self, window):
        if self.app == "installer" and LIVE:
            return True  # the installer does not close: it is the only thing on screen while installing
        if self.app == "music" and getattr(window, "_playing", False):
            window.minimize()  # like the Windows tray: the music keeps playing
            return True
        self.pages.pop(window, None)
        return False

    def _begin_drag(self, window, m, edge=None):
        surface = window.get_surface()
        seat = Gdk.Display.get_default().get_default_seat()
        if surface is None or seat is None:
            return
        z = scale()
        x, y = float(m.get("x", 0)) * z, float(m.get("y", 0)) * z
        pointer = seat.get_pointer()
        if edge is None:
            surface.begin_move(pointer, 1, x, y, Gdk.CURRENT_TIME)
        else:
            surface.begin_resize(edge, pointer, 1, x, y, Gdk.CURRENT_TIME)

    def on_message(self, window: Gtk.Window, m: dict):
        kind = m.get("type")
        page = self.pages.get(window)
        if kind == "title":
            window.set_title(str(m.get("title") or app_name(self.app)))
        elif kind == "close":
            window.close()
        elif kind == "force_close":
            self.pages.pop(window, None)
            window.destroy()
        elif kind == "minimize":
            if not (self.app == "installer" and LIVE):
                window.minimize()
        elif kind == "maximize":
            window.unmaximize() if window.is_maximized() else window.maximize()
        elif kind == "move":
            self._begin_drag(window, m)
        elif kind == "resize":
            self._begin_drag(window, m, EDGES.get(str(m.get("edge")), Gdk.SurfaceEdge.SOUTH_EAST))
        elif kind == "mini":
            z = scale()
            if window in self.size_before_mini:
                width, height = self.size_before_mini.pop(window)
                window.set_default_size(width, height)
            else:
                if window.is_maximized():
                    window.unmaximize()
                self.size_before_mini[window] = (window.get_width(), window.get_height())
                window.set_default_size(round(380 * z), round(100 * z))
        elif kind == "playing":
            window._playing = bool(m.get("playing"))
        elif kind == "open":
            open_app(str(m.get("app")), m.get("props") or {})
        elif kind == "launch":
            launch_desktop(str(m.get("desktop")))
        elif kind == "scale" and page:
            page.set_scale(scale())
        elif kind == "publish":
            publish(m.get("event") or {})


def main():
    if LIVE and len(sys.argv) > 1 and sys.argv[1] != "installer":
        sys.exit(0)  # while installing, no other program opens
    if len(sys.argv) < 2 or sys.argv[1] not in APPS:
        print("Usage: alba-app <" + "|".join(APPS) + "> [props-json]", file=sys.stderr)
        sys.exit(2)
    GLib.set_prgname(f"org.alba.{sys.argv[1]}")
    sys.exit(AlbaApp(sys.argv[1]).run(sys.argv))


if __name__ == "__main__":
    main()
