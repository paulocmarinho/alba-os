"""Entry point: python3 -m alba_server --port 7070 --token SECRET --web-root /usr/share/alba/web [--live]

Listens on 127.0.0.1 only and requires the session token on every API call.
"""

from __future__ import annotations

import argparse
import asyncio
import mimetypes
from pathlib import Path

# Importing a module registers its routes.
from . import (accounts, apps, audio, auth, desktop, events, files, installer, monitor, music,  # noqa: F401
               network, notifications, search, session, settings, store, system_info, terminal, trash, updates)
from .http import serve_connection
from .paths import ensure_standard_folders
from .runtime import RUNTIME


async def serve() -> None:
    events.attach_loop(asyncio.get_running_loop())
    ensure_standard_folders()
    server = await asyncio.start_server(serve_connection, "127.0.0.1", RUNTIME.port)
    print(f"alba-server: listening on http://127.0.0.1:{RUNTIME.port}", flush=True)
    updates.confirm_update_in_background()
    async with server:
        await server.serve_forever()


def main() -> None:
    parser = argparse.ArgumentParser(prog="alba-server", description="Alba OS system server")
    parser.add_argument("--port", type=int, default=7070)
    parser.add_argument("--token", required=True)
    parser.add_argument("--web-root", default="/usr/share/alba/web")
    parser.add_argument("--live", action="store_true", help="live (installation) session")
    parser.add_argument("--installer", default="/usr/share/alba/system/install.sh")
    args = parser.parse_args()
    RUNTIME.port, RUNTIME.token, RUNTIME.live = args.port, args.token, args.live
    RUNTIME.web_root, RUNTIME.installer = Path(args.web_root), Path(args.installer)
    mimetypes.add_type("application/javascript", ".js")
    mimetypes.add_type("text/css", ".css")
    mimetypes.add_type("font/woff2", ".woff2")
    updates.apply_system_settings_in_background()
    try:
        asyncio.run(serve())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
