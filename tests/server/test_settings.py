from alba_server import settings


def test_defaults_when_no_file():
    s = settings.load()
    assert s["language"] == "pt-BR"
    assert s["theme"] == "light"


def test_invalid_values_are_replaced():
    s = settings.save({"language": "klingon", "theme": "neon", "accent": "red", "scale": 3, "keyboard": "xx",
                       "wallpaper": "custom", "wallpaper_file": ""})
    assert s["language"] == "pt-BR"
    assert s["theme"] == "light"
    assert s["accent"] == settings.DEFAULTS["accent"]
    assert s["scale"] == settings.DEFAULTS["scale"]
    assert s["keyboard"] == "br"
    assert s["wallpaper"] == "rio"  # custom without a file falls back


def test_english_is_accepted_and_written_for_the_session():
    s = settings.save({"language": "en"})
    assert s["language"] == "en"
    assert (settings.CONFIG_DIR / "language").read_text().strip() == "en"


def test_dock_and_desktop_positions_are_cleaned():
    s = settings.save({"dock": ["files", "files", "bad name!", "firefox.desktop"],
                       "desktop_positions": {"a.txt": [1, 2], "b": [1], "c": [-1, 0], "d": "x"}})
    assert s["dock"] == ["files", "firefox.desktop"]
    assert s["desktop_positions"] == {"a.txt": [1, 2]}


def test_unknown_keys_are_ignored():
    s = settings.save({"hacker": True})
    assert "hacker" not in s
