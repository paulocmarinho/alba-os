"""The standard folders (Documents, Downloads, Pictures…) named in the user's language.

xdg-user-dirs names the folders after the locale it runs with. Run with another locale it creates a
second set next to the first (Documents and Documentos). Alba runs it with the user's language, and when
the language changes (or a second set already exists) it renames the folders: the contents of the old
folder move into the folder with the new name, and the old one goes away once empty. Nothing is
overwritten: an item whose name already exists in the new folder stays in the old one.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

HOME = Path.home()
USER_DIRS_FILE = HOME / ".config" / "user-dirs.dirs"

# Alba language → locale given to xdg-user-dirs.
LOCALES = {"pt-BR": "pt_BR.UTF-8", "en": "en_US.UTF-8"}

_LINE = re.compile(r'^XDG_([A-Z]+)_DIR="(.*)"\s*$')


def read_user_dirs(path: Path = USER_DIRS_FILE, home: Path = HOME) -> dict[str, Path]:
    """The folders configured in a user-dirs.dirs file: XDG key → absolute path (home excluded)."""
    folders: dict[str, Path] = {}
    try:
        lines = path.read_text("utf-8").splitlines()
    except OSError:
        return folders
    for line in lines:
        match = _LINE.match(line.strip())
        if not match:
            continue
        value = match.group(2).replace("$HOME", str(home))
        folder = Path(value)
        if folder.is_absolute() and folder != home:
            folders[match.group(1)] = folder
    return folders


def _xdg_env(locale: str) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if k not in ("LANGUAGE", "LC_ALL", "LC_MESSAGES", "LD_PRELOAD")}
    env["LANG"] = locale
    env["LC_ALL"] = locale
    return env


def folders_for(locale: str) -> dict[str, Path]:
    """The folder names xdg-user-dirs would use for a locale, without creating anything."""
    if not shutil.which("xdg-user-dirs-update"):
        return {}
    before = _home_entries()
    with tempfile.TemporaryDirectory() as tmp:
        output = Path(tmp) / "user-dirs.dirs"
        try:
            subprocess.run(["xdg-user-dirs-update", "--force", "--dummy-output", str(output)],
                           env=_xdg_env(locale), capture_output=True, timeout=10)
        except (OSError, subprocess.TimeoutExpired):
            return {}
        finally:
            # Only the names are wanted: remove any empty folder the dry run may have created.
            for name in _home_entries() - before:
                try:
                    (HOME / name).rmdir()
                except OSError:
                    pass
        return read_user_dirs(output)


def _home_entries() -> set[str]:
    try:
        return {p.name for p in HOME.iterdir()}
    except OSError:
        return set()


def merge_folder(old: Path, new: Path) -> None:
    """Move what is in `old` into `new` (never overwriting), then remove `old` if it ended up empty."""
    new.mkdir(parents=True, exist_ok=True)
    for item in list(old.iterdir()):
        target = new / item.name
        if not target.exists() and not target.is_symlink():
            item.rename(target)
    try:
        old.rmdir()
    except OSError:
        pass  # something stayed (a name that already existed in the new folder)


def plan(current: dict[str, Path], others: list[dict[str, Path]], wanted: dict[str, Path],
         home: Path = HOME) -> list[tuple[Path, Path]]:
    """(old, new) folder pairs to merge: the configured folder and the same folder in any other
    supported language, when they differ from the wanted name and exist."""
    moves: list[tuple[Path, Path]] = []
    for key, new in wanted.items():
        candidates = [current.get(key)] + [o.get(key) for o in others]
        for old in candidates:
            if (old and old != new and old.parent == home and old.is_dir() and not old.is_symlink()
                    and (old, new) not in moves):
                moves.append((old, new))
    return moves


def localize(language: str) -> None:
    """Make the standard folders follow `language` (called when the session starts)."""
    locale = LOCALES.get(language)
    if not locale or not shutil.which("xdg-user-dirs-update"):
        return
    wanted = folders_for(locale)
    if not wanted:
        return
    current = read_user_dirs()
    others = [folders_for(other) for lang, other in LOCALES.items() if lang != language]
    moves = plan(current, others, wanted)
    if current == wanted and not moves:
        return
    for old, new in moves:
        try:
            merge_folder(old, new)
        except OSError as error:
            print(f"alba-server: could not move {old} to {new}: {error}", flush=True)
    # Write the configuration (and create any folder still missing) in the user's language.
    try:
        subprocess.run(["xdg-user-dirs-update", "--force"], env=_xdg_env(locale), capture_output=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        pass
