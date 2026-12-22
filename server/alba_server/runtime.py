"""Process-wide settings decided at startup (command-line arguments)."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path


@dataclass
class Runtime:
    port: int = 7070
    token: str = ""
    web_root: Path = Path("/usr/share/alba/web")
    live: bool = False
    installer: Path = Path("/usr/share/alba/system/install.sh")


RUNTIME = Runtime()
