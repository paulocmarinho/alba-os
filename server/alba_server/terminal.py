"""The Terminal app: a login shell in a pseudo-terminal, over a WebSocket.

Messages from the page: {"type": "input", "data": str} and {"type": "resize", "rows": n, "cols": n}.
Messages to the page:   {"type": "output", "data": str} and {"type": "exit"}.
"""

from __future__ import annotations

import asyncio
import codecs
import fcntl
import json
import os
import pty
import pwd
import signal
import struct
import termios

from .http import WebSocket, socket
from .paths import HOME


@socket("/ws/terminal")
async def terminal_socket(ws: WebSocket) -> None:
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(str(HOME))
        env = dict(os.environ, TERM="xterm-256color", COLORTERM="truecolor")
        env.pop("LD_PRELOAD", None)
        shell = pwd.getpwuid(os.getuid()).pw_shell or "/bin/bash"
        os.execvpe(shell, [shell, "-l"], env)
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[bytes] = asyncio.Queue()

    def on_readable() -> None:
        try:
            data = os.read(fd, 65536)
        except OSError:
            data = b""
        queue.put_nowait(data)

    loop.add_reader(fd, on_readable)

    async def forward_output() -> None:
        decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
        while True:
            data = await queue.get()
            if not data:
                await ws.send_json({"type": "exit"})
                await ws.close()
                return
            await ws.send_json({"type": "output", "data": decoder.decode(data)})

    task = asyncio.create_task(forward_output())
    try:
        while (text := await ws.receive()) is not None:
            try:
                message = json.loads(text)
            except ValueError:
                continue
            if message.get("type") == "input":
                os.write(fd, str(message.get("data", "")).encode("utf-8"))
            elif message.get("type") == "resize":
                rows, cols = int(message.get("rows", 24)), int(message.get("cols", 80))
                fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    finally:
        loop.remove_reader(fd)
        task.cancel()
        for cleanup in (lambda: os.kill(pid, signal.SIGHUP), lambda: os.close(fd),
                        lambda: os.waitpid(pid, os.WNOHANG)):
            try:
                cleanup()
            except (OSError, ChildProcessError):
                pass
