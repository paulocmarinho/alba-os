"""Minimal HTTP/1.1 and WebSocket server on asyncio (standard library only).

Routes register themselves with :func:`route` (JSON in, JSON out) or :func:`raw_route`
(the handler builds the whole response, e.g. files and audio with Range support).
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import mimetypes
import struct
import urllib.parse
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Awaitable, Callable

from .errors import ApiError
from .runtime import RUNTIME

MAX_BODY = 4 * 1024 * 1024
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
STATUS_TEXT = {200: "OK", 204: "No Content", 206: "Partial Content", 400: "Bad Request", 401: "Unauthorized",
               403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 409: "Conflict",
               413: "Payload Too Large", 416: "Range Not Satisfiable", 500: "Internal Server Error",
               502: "Bad Gateway", 503: "Service Unavailable"}

JsonHandler = Callable[[dict, Any], Any]          # (query, body) -> JSON-serialisable result
RawHandler = Callable[["Request"], bytes]          # request -> full HTTP response
SocketHandler = Callable[["WebSocket"], Awaitable[None]]

ROUTES: dict[tuple[str, str], JsonHandler] = {}
RAW_ROUTES: dict[tuple[str, str], RawHandler] = {}
SOCKETS: dict[str, SocketHandler] = {}


def route(method: str, path: str):
    def register(handler: JsonHandler) -> JsonHandler:
        ROUTES[(method, path)] = handler
        return handler
    return register


def raw_route(method: str, path: str):
    def register(handler: RawHandler) -> RawHandler:
        RAW_ROUTES[(method, path)] = handler
        return handler
    return register


def socket(path: str):
    def register(handler: SocketHandler) -> SocketHandler:
        SOCKETS[path] = handler
        return handler
    return register


@dataclass
class Request:
    method: str
    path: str
    query: dict[str, str]
    headers: dict[str, str]
    body: bytes

    @classmethod
    def parse(cls, method: str, target: str, headers: dict[str, str], body: bytes) -> "Request":
        url = urllib.parse.urlsplit(target)
        query = {k: v[-1] for k, v in urllib.parse.parse_qs(url.query, keep_blank_values=True).items()}
        return cls(method, urllib.parse.unquote(url.path), query, headers, body)

    def cookie(self, name: str) -> str | None:
        for part in self.headers.get("cookie", "").split(";"):
            key, _, value = part.strip().partition("=")
            if key == name:
                return value
        return None

    def authorized(self) -> bool:
        return RUNTIME.token in (self.cookie("alba"), self.headers.get("x-alba-token"))

    def json(self) -> Any:
        return json.loads(self.body.decode("utf-8")) if self.body else {}


async def read_request(reader: asyncio.StreamReader) -> Request | None:
    line = await reader.readline()
    if not line:
        return None
    try:
        method, target, _ = line.decode("latin-1").strip().split(" ", 2)
    except ValueError:
        return None
    headers: dict[str, str] = {}
    while True:
        raw = await reader.readline()
        if raw in (b"\r\n", b"\n", b""):
            break
        key, _, value = raw.decode("latin-1").partition(":")
        headers[key.strip().lower()] = value.strip()
    length = int(headers.get("content-length", "0") or 0)
    if length > MAX_BODY:
        raise ApiError(413, "request_too_large")
    body = await reader.readexactly(length) if length else b""
    return Request.parse(method, target, headers, body)


def response(status: int, body: bytes = b"", content_type: str = "application/json; charset=utf-8",
             extra_headers: list[str] | None = None) -> bytes:
    head = [f"HTTP/1.1 {status} {STATUS_TEXT.get(status, 'OK')}", f"Content-Type: {content_type}",
            f"Content-Length: {len(body)}", "Cache-Control: no-store", "X-Content-Type-Options: nosniff",
            "Connection: keep-alive", *(extra_headers or [])]
    return ("\r\n".join(head) + "\r\n\r\n").encode("latin-1") + body


def json_response(status: int, data: Any, extra_headers: list[str] | None = None) -> bytes:
    return response(status, json.dumps(data, ensure_ascii=False).encode("utf-8"), extra_headers=extra_headers)


def error_response(error: ApiError) -> bytes:
    return json_response(error.status, error.to_json())


def static_file(request: Request) -> bytes:
    """Files of the web interface; unknown paths fall back to index.html (single-page app)."""
    root = RUNTIME.web_root.resolve()
    target = (root / (request.path.lstrip("/") or "index.html")).resolve()
    try:
        target.relative_to(root)
    except ValueError:
        return error_response(ApiError(403, "forbidden"))
    if not target.is_file():
        target = root / "index.html"
    content_type = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
    if content_type.startswith("text/") or content_type == "application/javascript":
        content_type += "; charset=utf-8"
    extra = []
    if request.query.get("t") == RUNTIME.token:
        extra.append(f"Set-Cookie: alba={RUNTIME.token}; Path=/; HttpOnly; SameSite=Strict")
    return response(200, target.read_bytes(), content_type, extra)


def file_response(path: Path, extra_headers: list[str] | None = None) -> bytes:
    content_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    return response(200, path.read_bytes(), content_type, extra_headers)


class WebSocket:
    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        self.reader = reader
        self.writer = writer
        self.open = True

    @staticmethod
    def handshake(request: Request) -> bytes:
        key = request.headers.get("sec-websocket-key", "")
        accept = base64.b64encode(hashlib.sha1((key + WS_GUID).encode()).digest()).decode()
        return ("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                f"Sec-WebSocket-Accept: {accept}\r\n\r\n").encode()

    async def receive(self) -> str | None:
        """Text of the next message, or None once the socket is closed."""
        parts: list[bytes] = []
        while True:
            try:
                b1, b2 = await self.reader.readexactly(2)
            except (asyncio.IncompleteReadError, ConnectionError):
                self.open = False
                return None
            final, opcode = b1 & 0x80, b1 & 0x0F
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack("!H", await self.reader.readexactly(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", await self.reader.readexactly(8))[0]
            mask = await self.reader.readexactly(4) if b2 & 0x80 else b"\0\0\0\0"
            data = bytearray(await self.reader.readexactly(length))
            for i in range(len(data)):
                data[i] ^= mask[i % 4]
            if opcode == 0x8:
                await self.close()
                return None
            if opcode == 0x9:
                await self._send(0xA, bytes(data))
                continue
            if opcode in (0x0, 0x1, 0x2):
                parts.append(bytes(data))
                if final:
                    return b"".join(parts).decode("utf-8", errors="replace")

    async def _send(self, opcode: int, data: bytes) -> None:
        if not self.open:
            return
        head = bytearray([0x80 | opcode])
        n = len(data)
        if n < 126:
            head.append(n)
        elif n < 65536:
            head.append(126)
            head += struct.pack("!H", n)
        else:
            head.append(127)
            head += struct.pack("!Q", n)
        try:
            self.writer.write(bytes(head) + data)
            await self.writer.drain()
        except ConnectionError:
            self.open = False

    async def send(self, text: str) -> None:
        await self._send(0x1, text.encode("utf-8"))

    async def send_json(self, data: Any) -> None:
        await self.send(json.dumps(data, ensure_ascii=False))

    async def close(self) -> None:
        if self.open:
            await self._send(0x8, b"")
            self.open = False


async def _dispatch(request: Request) -> bytes:
    loop = asyncio.get_running_loop()
    key = (request.method, request.path)
    if key in RAW_ROUTES:
        return await loop.run_in_executor(None, RAW_ROUTES[key], request)
    handler = ROUTES.get(key)
    if handler is None:
        raise ApiError(404, "unknown_route", f"{request.method} {request.path}")
    result = await loop.run_in_executor(None, handler, request.query, request.json())
    return json_response(200, result)


async def serve_connection(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    try:
        while True:
            try:
                request = await read_request(reader)
            except ApiError as e:
                writer.write(error_response(e))
                await writer.drain()
                break
            if request is None:
                break
            if request.path in SOCKETS:
                if not request.authorized():
                    writer.write(error_response(ApiError(401, "invalid_session")))
                    await writer.drain()
                    break
                writer.write(WebSocket.handshake(request))
                await writer.drain()
                await SOCKETS[request.path](WebSocket(reader, writer))
                break
            if request.path.startswith("/api/"):
                if not request.authorized():
                    data = error_response(ApiError(401, "invalid_session"))
                else:
                    try:
                        data = await _dispatch(request)
                    except ApiError as e:
                        data = error_response(e)
                    except PermissionError as e:
                        data = error_response(ApiError(403, "permission_denied", str(e)))
                    except (OSError, ValueError) as e:
                        data = error_response(ApiError(500, "internal_error", str(e)))
            else:
                data = static_file(request)
            writer.write(data)
            await writer.drain()
    except (ConnectionError, asyncio.IncompleteReadError):
        pass
    finally:
        try:
            writer.close()
        except Exception:  # noqa: BLE001 - the peer may already be gone
            pass
