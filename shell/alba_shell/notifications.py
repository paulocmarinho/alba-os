"""Notification server (org.freedesktop.Notifications).

Programs such as Firefox announce "download finished" through this interface. Without a server
those notifications were lost. The shell shows each one as a toast over the screen.
"""
from __future__ import annotations

import re

from gi.repository import Gio, GLib

XML = """
<node>
  <interface name="org.freedesktop.Notifications">
    <method name="Notify">
      <arg type="s" direction="in"/><arg type="u" direction="in"/><arg type="s" direction="in"/>
      <arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="as" direction="in"/>
      <arg type="a{sv}" direction="in"/><arg type="i" direction="in"/><arg type="u" direction="out"/>
    </method>
    <method name="CloseNotification"><arg type="u" direction="in"/></method>
    <method name="GetCapabilities"><arg type="as" direction="out"/></method>
    <method name="GetServerInformation">
      <arg type="s" direction="out"/><arg type="s" direction="out"/><arg type="s" direction="out"/><arg type="s" direction="out"/>
    </method>
    <signal name="NotificationClosed"><arg type="u"/><arg type="u"/></signal>
    <signal name="ActionInvoked"><arg type="u"/><arg type="s"/></signal>
  </interface>
</node>
"""


def strip_markup(text: str) -> str:
    return re.sub(r"<[^>]+>", "", text or "").strip()


class NotificationServer:
    def __init__(self, show):
        """show(app, title, body, desktop_entry) is called for each notification."""
        self.show = show
        self.next_id = 1
        self.connection = None
        self.interface = Gio.DBusNodeInfo.new_for_xml(XML).interfaces[0]
        Gio.bus_own_name(Gio.BusType.SESSION, "org.freedesktop.Notifications",
                         Gio.BusNameOwnerFlags.REPLACE, self._acquired, None, None)

    def _acquired(self, connection, _name):
        self.connection = connection
        connection.register_object("/org/freedesktop/Notifications", self.interface, self._call, None, None)

    def _call(self, connection, _sender, path, interface, method, params, invocation):
        if method == "Notify":
            app, replaces, _icon, title, body, _actions, hints, _timeout = params.unpack()
            desktop = str((hints or {}).get("desktop-entry") or "")
            notification_id = replaces or self.next_id
            if not replaces:
                self.next_id += 1
            try:
                self.show(app, title, strip_markup(body), desktop)
            except Exception:  # noqa: BLE001 - a broken toast must never break the D-Bus service
                pass
            invocation.return_value(GLib.Variant("(u)", (notification_id,)))
        elif method == "CloseNotification":
            (notification_id,) = params.unpack()
            connection.emit_signal(None, path, interface, "NotificationClosed",
                                   GLib.Variant("(uu)", (notification_id, 3)))
            invocation.return_value(None)
        elif method == "GetCapabilities":
            invocation.return_value(GLib.Variant("(as)", (["body"],)))
        elif method == "GetServerInformation":
            invocation.return_value(GLib.Variant("(ssss)", ("Alba", "Alba OS", "1.0", "1.2")))
