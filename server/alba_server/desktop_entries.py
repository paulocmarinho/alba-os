"""Reading .desktop files (freedesktop.org Desktop Entry) and finding app icons."""

from __future__ import annotations

import configparser
import os
import re
from pathlib import Path

from .paths import HOME

ICON_THEMES = ("hicolor", "Adwaita")
ICON_SIZES = ("scalable", "512x512", "256x256", "128x128", "96x96", "64x64", "48x48")


def application_dirs() -> list[Path]:
    data_dirs = os.environ.get("XDG_DATA_DIRS", "/usr/local/share:/usr/share").split(":")
    return [HOME / ".local/share/applications", HOME / ".local/share/flatpak/exports/share/applications",
            Path("/var/lib/flatpak/exports/share/applications")] + [Path(d) / "applications" for d in data_dirs if d]


def _locale_keys(key: str) -> list[str]:
    """Localised keys to try, in order, for the user's language (e.g. Name[pt_BR], Name[pt], Name)."""
    from .settings import load
    language = load()["language"]
    variants = {"pt-BR": ["pt_BR", "pt"], "en": []}.get(language, [])
    return [f"{key}[{v}]" for v in variants] + [key]


def read(path: Path) -> dict | None:
    """The fields Alba uses from an application's .desktop file, or None if it is not an app."""
    parser = configparser.RawConfigParser(strict=False, interpolation=None)
    parser.optionxform = str
    try:
        parser.read(path, encoding="utf-8")
        entry = parser["Desktop Entry"]
    except (configparser.Error, KeyError, UnicodeDecodeError):
        return None
    if entry.get("Type", "Application") != "Application":
        return None
    name = next((entry[k] for k in _locale_keys("Name") if entry.get(k)), path.stem)
    return {
        "name": name,
        "icon": entry.get("Icon", ""),
        "hidden": entry.get("NoDisplay", "").lower() == "true" or entry.get("Hidden", "").lower() == "true",
        "terminal": entry.get("Terminal", "").lower() == "true",
        "mime_types": [t for t in entry.get("MimeType", "").split(";") if t],
        "exec": entry.get("Exec", ""),
        "wm_class": entry.get("StartupWMClass", ""),
    }


def find(desktop_id: str) -> Path | None:
    """The .desktop file for an id like "firefox.desktop" (user dirs first, like the menu)."""
    if not re.fullmatch(r"[\w.\-]+\.desktop", desktop_id or ""):
        return None
    for folder in application_dirs():
        if (folder / desktop_id).is_file():
            return folder / desktop_id
    return None


def icon_path(name: str) -> Path | None:
    """Icon file for a theme icon name (searches icon themes and Flatpak exports)."""
    if not name:
        return None
    if name.startswith("/") and Path(name).is_file():
        return Path(name)
    if not re.fullmatch(r"[\w.\-+]+", name):
        return None
    bases = [HOME / ".local/share/icons", HOME / ".local/share/flatpak/exports/share/icons",
             Path("/var/lib/flatpak/exports/share/icons"), Path("/usr/share/icons")]
    for base in bases:
        for theme in ICON_THEMES:
            for size in ICON_SIZES:
                for ext in (".svg", ".png"):
                    candidate = base / theme / size / "apps" / f"{name}{ext}"
                    if candidate.is_file():
                        return candidate
    for ext in (".svg", ".png", ".xpm"):
        candidate = Path("/usr/share/pixmaps") / f"{name}{ext}"
        if candidate.is_file():
            return candidate
    return None
