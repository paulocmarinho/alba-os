"""Window frames (labwc) at Alba's size and theme.

labwc does not follow the pages' "Interface size": title bars, buttons and text were too small
at 125% and 150%. The shell writes a copy of labwc's theme and configuration into the user's
folder, with sizes multiplied by the scale and dark colours when dark mode is on, and asks
labwc to reload.
"""
from __future__ import annotations

import os
import re
import shutil
import signal
from pathlib import Path

SYSTEM_THEME = Path("/usr/share/themes/Alba/labwc")
SYSTEM_CONFIG = Path("/etc/xdg/labwc")
HOME = Path.home()
USER_THEME = HOME / ".local/share/themes/Alba/labwc"
USER_CONFIG = HOME / ".config/labwc"

# Sizes in pixels that grow with the scale.
SIZES = ("padding.height", "padding.width", "window.titlebar.padding.width", "window.button.width",
           "window.button.height", "window.button.spacing", "window.button.hover.bg.corner-radius",
           "menu.items.padding.x", "menu.items.padding.y", "osd.window-switcher.width",
           "osd.window-switcher.padding", "osd.window-switcher.item.padding.x",
           "osd.window-switcher.item.padding.y")

DARK = {
    "window.active.border.color": "#2c3050",
    "window.inactive.border.color": "#262a44",
    "window.active.title.bg.color": "#1f2238",
    "window.inactive.title.bg.color": "#1a1d30",
    "window.active.label.text.color": "#e8eaf6",
    "window.inactive.label.text.color": "#7d84a0",
    "window.button.hover.bg.color": "#33385a",
    "window.active.button.unpressed.image.color": "#d6daf0",
    "window.inactive.button.unpressed.image.color": "#6c7390",
    "menu.border.color": "#2c3050",
    "menu.items.bg.color": "#1f2238",
    "menu.items.text.color": "#e8eaf6",
    "menu.separator.color": "#33385a",
    "osd.bg.color": "#1f2238f0",
    "osd.border.color": "#2c3050",
    "osd.label.text.color": "#e8eaf6",
}



# Tint of the "glass" through the day (the same as the web UI's daylight module):
# (light, dark) pairs of (title bar background, border).
PHASES = {
    "dawn": (("#ebeaf5", "#d9d6ec"), ("#1b1a2e", "#2c2a48")),
    "morning": (("#f7eee8", "#ecdccf"), ("#241d22", "#3a2e33")),
    "day": (("#eef2f8", "#d8dfeb"), ("#1d2033", "#2d3250")),
    "afternoon": (("#f6ece0", "#eadac6"), ("#251f1d", "#3b312b")),
    "night": (("#e7eaf4", "#d3d8ea"), ("#171a2f", "#272c4c")),
}


def phase_of_day(hour: int) -> str:
    if hour < 5:
        return "dawn"
    if hour < 10:
        return "morning"
    if hour < 16:
        return "day"
    if hour < 19:
        return "afternoon"
    return "night"


def _write_if_changed(path: Path, text: str) -> bool:
    try:
        if path.read_text("utf-8") == text:
            return False
    except OSError:
        pass
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, "utf-8")
    return True


def apply(scale: float, dark: bool, accent: str | None = None, phase: str | None = None,
          language: str = "pt-BR") -> None:
    if not (SYSTEM_THEME / "themerc").exists() or not (SYSTEM_CONFIG / "rc.xml").exists():
        return
    changed = False

    # Theme: sizes and colours.
    tone = PHASES.get(phase or "")
    glass, border = (tone[1] if dark else tone[0]) if tone else (None, None)
    lines = []
    for line in (SYSTEM_THEME / "themerc").read_text("utf-8").splitlines():
        m = re.match(r"^([\w.\-]+):\s*(.+)$", line)
        if m:
            key, value = m.groups()
            if key in SIZES and value.isdigit():
                value = str(round(int(value) * scale))
            elif dark and key in DARK:
                value = DARK[key]
            elif key == "menu.items.active.bg.color" and accent:
                value = accent
            if glass and key in ("window.active.title.bg.color", "window.inactive.title.bg.color"):
                value = glass
            elif border and key in ("window.active.border.color", "window.inactive.border.color"):
                value = border
            line = f"{key}: {value}"
        lines.append(line)
    changed |= _write_if_changed(USER_THEME / "themerc", "\n".join(lines) + "\n")

    # Button icons, at the right size and colour.
    side = round(16 * scale)
    colour = DARK["window.active.button.unpressed.image.color"] if dark else None
    for svg in SYSTEM_THEME.glob("*.svg"):
        text = svg.read_text("utf-8")
        text = re.sub(r'width="16" height="16"', f'width="{side}" height="{side}"', text, count=1)
        if colour and "_hover" not in svg.name:
            text = text.replace("#3a4660", colour).replace("#a3abbd", "#6c7390")
        changed |= _write_if_changed(USER_THEME / svg.name, text)

    # Configuration: larger title bar and menu text.
    rc = (SYSTEM_CONFIG / "rc.xml").read_text("utf-8")
    rc = re.sub(r"<size>(\d+)</size>", lambda m: f"<size>{round(int(m.group(1)) * scale)}</size>", rc)
    rc = re.sub(r"<cornerRadius>(\d+)</cornerRadius>",
                lambda m: f"<cornerRadius>{round(int(m.group(1)) * scale)}</cornerRadius>", rc)
    changed |= _write_if_changed(USER_CONFIG / "rc.xml", rc)
    # labwc looks for the other files next to rc.xml. The window menu follows the language.
    menu = SYSTEM_CONFIG / f"menu.{language}.xml"
    if not menu.exists():
        menu = SYSTEM_CONFIG / "menu.pt-BR.xml"
    if menu.exists():
        changed |= _write_if_changed(USER_CONFIG / "menu.xml", menu.read_text("utf-8"))
    for name in ("autostart", "environment", "shutdown"):
        source = SYSTEM_CONFIG / name
        if source.exists():
            changed |= _write_if_changed(USER_CONFIG / name, source.read_text("utf-8"))
            if os.access(source, os.X_OK):
                (USER_CONFIG / name).chmod(0o755)

    if changed:
        reload()


def reload() -> None:
    pid = os.environ.get("LABWC_PID")
    if pid and pid.isdigit():
        try:
            os.kill(int(pid), signal.SIGHUP)  # same as "labwc --reconfigure"
            return
        except OSError:
            pass
    if shutil.which("labwc"):
        os.system("labwc --reconfigure >/dev/null 2>&1")
