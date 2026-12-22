"""API errors.

Every error the server reports has a stable machine-readable ``code`` (``file_not_found``,
``name_taken`` …) plus an English ``message`` for logs. The interface translates the code into
the user's language, so no user-facing text lives in the backend.
"""

from __future__ import annotations

from typing import Any


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str = "", **params: Any):
        super().__init__(message or code)
        self.status = status
        self.code = code
        self.message = message or code.replace("_", " ")
        self.params = params

    def to_json(self) -> dict:
        body: dict[str, Any] = {"code": self.code, "message": self.message}
        if self.params:
            body["params"] = self.params
        return {"error": body}


def bad_request(code: str, message: str = "", **params: Any) -> ApiError:
    return ApiError(400, code, message, **params)


def forbidden(code: str, message: str = "", **params: Any) -> ApiError:
    return ApiError(403, code, message, **params)


def not_found(code: str, message: str = "", **params: Any) -> ApiError:
    return ApiError(404, code, message, **params)


def conflict(code: str, message: str = "", **params: Any) -> ApiError:
    return ApiError(409, code, message, **params)


def failed(code: str, message: str = "", **params: Any) -> ApiError:
    return ApiError(500, code, message, **params)
