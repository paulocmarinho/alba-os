import asyncio
import json

from alba_server import http, settings  # noqa: F401 - settings registers its routes
from alba_server.runtime import RUNTIME


def request(method, target, body=b"", token="secret"):
    RUNTIME.token = "secret"
    headers = {"x-alba-token": token, "content-length": str(len(body))}
    return http.Request.parse(method, target, headers, body)


def test_error_json_shape():
    err = http.ApiError(409, "name_taken", name="x")
    assert err.to_json() == {"error": {"code": "name_taken", "message": "name taken", "params": {"name": "x"}}}


def test_dispatch_known_and_unknown_routes():
    data = asyncio.run(http._dispatch(request("GET", "/api/settings")))
    assert data.startswith(b"HTTP/1.1 200")
    assert json.loads(data.split(b"\r\n\r\n", 1)[1])["settings"]["language"] in ("pt-BR", "en")
    try:
        asyncio.run(http._dispatch(request("GET", "/api/missing")))
    except http.ApiError as e:
        assert e.code == "unknown_route"


def test_token_is_required():
    assert request("GET", "/api/settings").authorized()
    assert not request("GET", "/api/settings", token="wrong").authorized()
