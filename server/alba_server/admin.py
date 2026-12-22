"""Calls to Alba's privileged helper (/usr/lib/alba/alba-admin, allowed through sudo for admins).

The helper reports failures as a last line ``ERROR <code> <message>``; that code becomes the
API error code, so the interface can explain it in the user's language.
"""

from __future__ import annotations

import os
import re
import subprocess

from .errors import ApiError

HELPER = "/usr/lib/alba/alba-admin"


def command(*args: str) -> list[str]:
    cmd = [HELPER, *args]
    return cmd if os.getuid() == 0 else ["sudo", "-n", *cmd]


def error_from_output(output: str, default: str = "admin_failed") -> ApiError:
    for line in reversed(output.strip().splitlines()):
        match = re.match(r"ERROR (\w+)\s*(.*)", line)
        if match:
            return ApiError(400, match.group(1), match.group(2))
    last = output.strip().splitlines()[-1] if output.strip() else ""
    return ApiError(500, default, last)


def run(*args: str, stdin: str | None = None, timeout: float = 600) -> str:
    try:
        result = subprocess.run(command(*args), input=stdin, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired as e:
        raise ApiError(500, "admin_timeout") from e
    if result.returncode != 0:
        raise error_from_output(result.stdout + "\n" + result.stderr)
    return result.stdout


def run_detached(*args: str) -> None:
    subprocess.Popen(command(*args), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
