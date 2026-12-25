"""Filesystem locations and the rules for which paths the user may change."""

from __future__ import annotations

import mimetypes
import os
import pwd
import subprocess
from pathlib import Path

from .errors import ApiError, forbidden, not_found

HOME = Path.home()
CONFIG_DIR = HOME / ".config" / "alba"
CACHE_DIR = HOME / ".cache" / "alba"
TRASH_DIR = HOME / ".local" / "share" / "Trash"
SHARE_DIR = Path("/usr/share/alba")
STATE_DIR = Path("/var/lib/alba")
SYSTEM_CONFIG_DIR = Path("/etc/alba")

# Folders every account gets. The names follow the user's language (xdg-user-dirs); these are
# the XDG keys, not names.
STANDARD_FOLDERS = ("DOCUMENTS", "DOWNLOAD", "PICTURES", "MUSIC", "VIDEOS")

ARCHIVE_EXTENSIONS = {".zip", ".tar", ".gz", ".xz", ".zst", ".7z", ".rar"}
TEXT_EXTENSIONS = {".md", ".txt", ".json", ".conf", ".ini", ".sh", ".py", ".js", ".ts", ".tsx", ".css",
                   ".html", ".log", ".yml", ".yaml", ".toml", ".csv"}


def resolve(text: str | None, must_exist: bool = True) -> Path:
    """Turn a path sent by the interface into an absolute path ("~" is the home folder)."""
    if not text or text == "~":
        path = HOME
    elif text.startswith("~/"):
        path = HOME / text[2:]
    else:
        path = Path(text)
    path = Path(os.path.abspath(path))
    if must_exist and not path.exists() and not path.is_symlink():
        raise not_found("path_not_found", f"{path} does not exist")
    return path


def is_inside(path: Path, base: Path) -> bool:
    try:
        path.resolve().relative_to(base.resolve())
        return True
    except ValueError:
        return False


def in_home(path: Path) -> bool:
    return is_inside(path, HOME)


def on_removable_drive(path: Path) -> bool:
    """USB sticks and external disks mounted by udisks may be changed too."""
    user = pwd.getpwuid(os.getuid()).pw_name
    for base in (Path("/run/media") / user, Path("/media")):
        try:
            if len(path.resolve().relative_to(base).parts) >= 1:
                return True
        except ValueError:
            continue
    return False


def is_writable(path: Path) -> bool:
    return in_home(path) or on_removable_drive(path)


def require_writable(path: Path) -> None:
    if not is_writable(path):
        raise forbidden("outside_home", f"{path} is outside the home folder and removable drives")


def valid_name(name: str | None) -> str:
    name = (name or "").strip()
    if not name or "/" in name or name in (".", "..") or len(name.encode()) > 255:
        raise ApiError(400, "invalid_name", f"invalid file name: {name!r}")
    return name


def free_name(folder: Path, name: str) -> Path:
    """"photo.jpg" taken → "photo (2).jpg", "photo (3).jpg"…"""
    target = folder / name
    if not target.exists() and not target.is_symlink():
        return target
    stem, suffix = (name, "") if target.is_dir() else (Path(name).stem, Path(name).suffix)
    n = 2
    while (folder / f"{stem} ({n}){suffix}").exists() or (folder / f"{stem} ({n}){suffix}").is_symlink():
        n += 1
    return folder / f"{stem} ({n}){suffix}"


def kind_of(path: Path) -> str:
    """Broad file kind used by the interface for icons and for picking the app that opens it."""
    if path.is_dir():
        return "folder"
    mime = mimetypes.guess_type(path.name)[0] or ""
    ext = path.suffix.lower()
    if mime.startswith("image/"):
        return "image"
    if mime.startswith("video/"):
        return "video"
    if mime.startswith("audio/"):
        return "audio"
    if ext in ARCHIVE_EXTENSIONS:
        return "archive"
    if mime.startswith("text/") or ext in TEXT_EXTENSIONS:
        return "text"
    if ext == ".pdf":
        return "pdf"
    return "file"


def user_dir(key: str) -> Path | None:
    """A standard folder (DESKTOP, DOCUMENTS…) from xdg-user-dirs, if configured."""
    try:
        result = subprocess.run(["xdg-user-dir", key], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        return None
    text = result.stdout.strip()
    if result.returncode != 0 or not text or Path(text) == HOME:
        return None
    return Path(text)


def desktop_dir() -> Path:
    folder = user_dir("DESKTOP")
    if folder is None or not in_home(folder):
        folder = HOME / "Desktop"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


_folders_localized = False


def ensure_standard_folders() -> None:
    global _folders_localized
    # Folder names follow the user's language; never let xdg-user-dirs pick names from whatever
    # locale this process happens to run with (that created a second, English set of folders).
    from . import settings, user_folders

    if not _folders_localized:  # once per session: a language change renames them at the next login
        _folders_localized = True
        user_folders.localize(settings.load().get("language", "pt-BR"))
    for key in STANDARD_FOLDERS:
        folder = user_dir(key)
        if folder:
            try:
                folder.mkdir(parents=True, exist_ok=True)
            except OSError:
                pass


def run(*cmd: str, stdin: str | None = None, timeout: float = 10) -> tuple[int, str, str]:
    """Run a command and return (exit code, stdout, stderr); never raises for a missing program."""
    try:
        result = subprocess.run(cmd, input=stdin, capture_output=True, text=True, timeout=timeout)
        return result.returncode, result.stdout, result.stderr
    except (FileNotFoundError, subprocess.TimeoutExpired) as e:
        return 127, "", str(e)


def clean_env() -> dict[str, str]:
    """Environment for programs the user opens: without the shell's layer-shell preload."""
    return {k: v for k, v in os.environ.items() if k != "LD_PRELOAD"}
