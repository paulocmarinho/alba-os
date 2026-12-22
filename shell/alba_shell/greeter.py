"""Alba OS login screen: the local page (?greeter=1) lists the accounts and asks for the password;
this process talks to greetd (the program that starts the session of whoever logs in).

Without greetd (tests), the password "alba" logs into any account and the program just exits.

Messages from the page: ready, login {login, password}, power {action: restart|shutdown}.
Messages to the page: accounts {accounts, last}, result {ok, error} where error is a code:
wrong_password, session_failed, greeter_unreachable, login_failed.
"""
from __future__ import annotations

import json
import os
import pwd
import socket
import struct
import subprocess
import sys
import threading
from pathlib import Path

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("WebKit", "6.0")
from gi.repository import Gdk, GLib, Gtk, WebKit  # noqa: E402

WEB_ROOT = Path(os.environ.get("ALBA_WEB", "/usr/share/alba/web"))
LAST_LOGIN = Path(os.environ.get("XDG_CACHE_HOME", "/tmp")) / "alba-greeter-last"
# Through a login shell, so the session has the same environment (PATH etc.) as from tty1.
SESSION = ["/bin/bash", "-l", "-c", "exec /usr/bin/alba-session"]


def accounts() -> list[dict]:
    found = []
    for p in pwd.getpwall():
        if 1000 <= p.pw_uid < 60000 and not p.pw_shell.endswith(("nologin", "false")) and Path(p.pw_dir).is_dir():
            name = (p.pw_gecos or "").split(",")[0].strip() or p.pw_name
            found.append({"login": p.pw_name, "name": name})
    return sorted(found, key=lambda a: a["name"].lower())


class Greetd:
    def __init__(self, path: str):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.connect(path)

    def _read(self, n: int) -> bytes:
        data = b""
        while len(data) < n:
            chunk = self.sock.recv(n - len(data))
            if not chunk:
                raise ConnectionError("greetd closed the connection")
            data += chunk
        return data

    def request(self, message: dict) -> dict:
        body = json.dumps(message).encode()
        self.sock.sendall(struct.pack("=I", len(body)) + body)
        (n,) = struct.unpack("=I", self._read(4))
        return json.loads(self._read(n))


def log_in(login: str, password: str) -> tuple[bool, str]:
    path = os.environ.get("GREETD_SOCK")
    if not path:  # test mode
        return (password == "alba", "" if password == "alba" else "wrong_password")
    try:
        greetd = Greetd(path)
        reply = greetd.request({"type": "create_session", "username": login})
        while True:
            if reply.get("type") == "auth_message":
                kind = reply.get("auth_message_type")
                response = password if kind in ("secret", "visible") else None
                reply = greetd.request({"type": "post_auth_message_response", "response": response})
            elif reply.get("type") == "success":
                reply = greetd.request({"type": "start_session", "cmd": SESSION,
                                        "env": ["ALBA_LOGGED_IN_WITH_PASSWORD=1"]})
                if reply.get("type") == "success":
                    return True, ""
                greetd.request({"type": "cancel_session"})
                return False, "session_failed"
            else:
                greetd.request({"type": "cancel_session"})
                print(f"alba-greeter: login refused: {reply.get('description', '')}", file=sys.stderr, flush=True)
                return False, "wrong_password" if reply.get("error_type") == "auth_error" else "login_failed"
    except (OSError, ConnectionError, ValueError) as error:
        print(f"alba-greeter: cannot reach greetd: {error}", file=sys.stderr, flush=True)
        return False, "greeter_unreachable"


class Greeter(Gtk.Application):
    def __init__(self):
        super().__init__(application_id="org.alba.greeter")

    def do_activate(self):
        manager = WebKit.UserContentManager()
        manager.register_script_message_handler("alba", None)
        manager.connect("script-message-received::alba", self.on_message)
        self.view = WebKit.WebView(user_content_manager=manager)
        settings = self.view.get_settings()
        settings.set_allow_file_access_from_file_urls(True)
        settings.set_enable_back_forward_navigation_gestures(False)
        if not any(Path("/dev/dri").glob("renderD*")):
            settings.set_hardware_acceleration_policy(WebKit.HardwareAccelerationPolicy.NEVER)
        self.view.set_background_color(Gdk.RGBA(0.17, 0.15, 0.19, 1))
        self.view.set_zoom_level(float(os.environ.get("ALBA_SCALE", "1.25")))
        self.view.connect("context-menu", lambda *_a: True)
        window = Gtk.ApplicationWindow(application=self, title="Alba")
        window.set_child(self.view)
        window.fullscreen()
        window.present()
        language = os.environ.get("ALBA_LANGUAGE", "pt-BR")
        self.view.load_uri((WEB_ROOT / "index.html").as_uri() + f"?greeter=1&lang={language}")

    def send(self, message: dict):
        js = f"window.__alba && window.__alba.receive({json.dumps(message, ensure_ascii=False)})"
        self.view.evaluate_javascript(js, -1, None, None, None, None, None)

    def on_message(self, _manager, value):
        try:
            message = json.loads(value.to_json(0))
        except (ValueError, AttributeError):
            return
        kind = message.get("type")
        if kind == "ready":
            last = LAST_LOGIN.read_text().strip() if LAST_LOGIN.exists() else ""
            self.send({"type": "accounts", "accounts": accounts(), "last": last})
        elif kind == "login":
            login, password = str(message.get("login", "")), str(message.get("password", ""))
            threading.Thread(target=self._log_in, args=(login, password), daemon=True).start()
        elif kind == "power":
            action = "reboot" if message.get("action") == "restart" else "poweroff"
            subprocess.Popen(["systemctl", action])

    def _log_in(self, login: str, password: str):
        ok, error = log_in(login, password)
        GLib.idle_add(self._result, login, ok, error)

    def _result(self, login: str, ok: bool, error: str):
        self.send({"type": "result", "ok": ok, "error": error})
        if ok:
            try:
                LAST_LOGIN.parent.mkdir(parents=True, exist_ok=True)
                LAST_LOGIN.write_text(login)
            except OSError:
                pass
            if os.environ.get("ALBA_GREETER_TEST") != "1":
                GLib.timeout_add(400, self.quit)  # greetd starts the session once the greeter exits
        return False


def main():
    sys.exit(Greeter().run([]))


if __name__ == "__main__":
    main()
