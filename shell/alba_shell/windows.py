"""List of open windows (of any program), through the wlr-foreign-toplevel protocol.

This is how the dock knows Firefox is open and which window is active, and how it can raise,
minimize or close a window. Each window is a dict: id, title, app, active, minimized, maximized.
"""
from __future__ import annotations

import importlib
import os
import struct
import subprocess
import sys
from pathlib import Path

from gi.repository import GLib

WAYLAND_XML = "/usr/share/wayland/wayland.xml"
TOPLEVEL_XML = "/usr/share/wlr-protocols/unstable/wlr-foreign-toplevel-management-unstable-v1.xml"
PROTOCOL_DIR = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "alba" / "protocols"

MAXIMIZED, MINIMIZED, ACTIVATED, FULLSCREEN = 0, 1, 2, 3


def _generate(package: Path) -> None:
    """Run pywayland's scanner through its API (its command line needs pkg-config)."""
    from pywayland.scanner import Protocol

    protocols = [Protocol.parse_file(x) for x in (WAYLAND_XML, TOPLEVEL_XML)]
    imports = {interface.name: protocol.name for protocol in protocols for interface in protocol.interface}
    for protocol in protocols:
        protocol.output(str(package), imports)


def _modules():
    """Generate (once) the Python classes of the protocol with pywayland's scanner."""
    package = PROTOCOL_DIR / "albaproto"
    target = package / "wlr_foreign_toplevel_management_unstable_v1"
    if not target.exists():
        package.mkdir(parents=True, exist_ok=True)
        (package / "__init__.py").write_text("")
        try:
            _generate(package)
        except Exception as error:  # noqa: BLE001
            result = subprocess.run([sys.executable, "-m", "pywayland.scanner", "-i", WAYLAND_XML, TOPLEVEL_XML,
                                     "-o", str(package)], capture_output=True, text=True)
            if result.returncode != 0:
                raise RuntimeError(f"pywayland scanner failed ({error}): {result.stderr.strip()[-300:]}") from error
    if str(PROTOCOL_DIR) not in sys.path:
        sys.path.insert(0, str(PROTOCOL_DIR))
    toplevel = importlib.import_module("albaproto.wlr_foreign_toplevel_management_unstable_v1")
    wayland = importlib.import_module("albaproto.wayland")
    return toplevel.ZwlrForeignToplevelManagerV1, wayland.WlSeat


def _states(value) -> set[int]:
    if isinstance(value, (bytes, bytearray)):
        return set(struct.unpack(f"={len(value) // 4}I", bytes(value)))
    try:
        return {int(v) for v in value}
    except TypeError:
        return set()


_FAILED = [False]


def _guard_pywayland():
    """If pywayland cannot parse an event (e.g. a new window being created), the list would miss
    that window. Mark the failure so the shell rebuilds the list from scratch."""
    try:
        from pywayland.protocol_core import message
    except ImportError:
        return
    original = message.Message.c_to_arguments
    if getattr(original, "_alba", False):
        return

    def guarded(self, *args, **kwargs):
        try:
            return original(self, *args, **kwargs)
        except RuntimeError:
            _FAILED[0] = True
            raise

    guarded._alba = True
    message.Message.c_to_arguments = guarded


class WindowList:
    def __init__(self, on_change, on_failure=None):
        from pywayland.client import Display

        _guard_pywayland()
        self.on_failure = on_failure
        self.running = True
        self.on_change = on_change
        self.windows: dict[int, dict] = {}
        self.handles: dict[int, object] = {}
        self.next_id = 1
        self.order: list[int] = []  # most recently used first (Alt+Tab)
        self.manager = None
        self.seat = None
        self.Manager, self.Seat = _modules()
        self.display = Display()
        self.display.connect()
        # Kept on purpose: if the registry is garbage collected, pywayland sometimes cannot find
        # the connection any more when a new window appears ("Cannot find display").
        self.registry = registry = self.display.get_registry()
        registry.dispatcher["global"] = self._global
        self.display.roundtrip()
        self.display.roundtrip()
        GLib.io_add_watch(self.display.get_fd(), GLib.IO_IN, self._read)
        self.display.flush()

    @property
    def available(self) -> bool:
        return self.manager is not None

    def _global(self, registry, name, interface, version):
        if interface == "zwlr_foreign_toplevel_manager_v1":
            self.manager = registry.bind(name, self.Manager, min(version, 3))
            self.manager.dispatcher["toplevel"] = self._new_window
        elif interface == "wl_seat" and self.seat is None:
            self.seat = registry.bind(name, self.Seat, min(version, 5))

    def _new_window(self, _manager, handle):
        window_id = self.next_id
        self.next_id += 1
        data = {"id": window_id, "title": "", "app": "", "active": False, "minimized": False, "maximized": False}
        self.windows[window_id] = data
        self.handles[window_id] = handle

        def on_title(_h, title):
            data["title"] = title

        def on_app_id(_h, app):
            data["app"] = app

        def on_state(_h, value):
            states = _states(value)
            data["active"] = ACTIVATED in states
            if data["active"]:
                if window_id in self.order:
                    self.order.remove(window_id)
                self.order.insert(0, window_id)
            elif window_id not in self.order:
                self.order.append(window_id)
            data["minimized"] = MINIMIZED in states
            data["maximized"] = MAXIMIZED in states

        def on_done(_h):
            self.on_change()

        def on_closed(_h):
            self.windows.pop(window_id, None)
            self.handles.pop(window_id, None)
            if window_id in self.order:
                self.order.remove(window_id)
            try:
                handle.destroy()
            except Exception:  # noqa: BLE001
                pass
            self.on_change()

        handle.dispatcher["title"] = on_title
        handle.dispatcher["app_id"] = on_app_id
        handle.dispatcher["state"] = on_state
        handle.dispatcher["done"] = on_done
        handle.dispatcher["closed"] = on_closed

    def _read(self, *_a):
        if not self.running:
            return False
        try:
            self.display.dispatch(block=True)
            self.display.flush()
        except Exception as error:  # noqa: BLE001
            print("windows: connection lost:", error, flush=True)
            return False
        if _FAILED[0] and self.on_failure:
            _FAILED[0] = False
            print("windows: an event was lost; rebuilding the window list", flush=True)
            GLib.idle_add(self.on_failure)
        return True

    def close_connection(self):
        self.running = False
        try:
            self.display.disconnect()
        except Exception:  # noqa: BLE001
            pass

    def _handle(self, window_id):
        return self.handles.get(int(window_id))

    def activate(self, window_id):
        handle = self._handle(window_id)
        if handle and self.seat:
            if self.windows[int(window_id)]["minimized"]:
                handle.unset_minimized()
            handle.activate(self.seat)
            self.display.flush()

    def minimize(self, window_id):
        handle = self._handle(window_id)
        if handle:
            handle.set_minimized()
            self.display.flush()

    def close(self, window_id):
        handle = self._handle(window_id)
        if handle:
            handle.close()
            self.display.flush()

    def recent(self) -> list[dict]:
        """Windows in order of use, for Alt+Tab."""
        ids = [i for i in self.order if i in self.windows] + [i for i in self.windows if i not in self.order]
        return [dict(self.windows[i]) for i in ids if self.windows[i]["app"] or self.windows[i]["title"]]

    def all(self) -> list[dict]:
        return [dict(w) for w in self.windows.values() if w["app"] or w["title"]]
