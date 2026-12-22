"""The interface's message catalogues: every language has the same placeholders and no empty text."""
import re
from pathlib import Path

MESSAGES = Path(__file__).resolve().parents[2] / "web" / "src" / "i18n" / "messages"
BLOCK = re.compile(r"defineMessages\(\n  \{\n(.*?)\n  \},\n  \{\n(.*?)\n  \},\n\);", re.S)
ENTRY = re.compile(r'^    "((?:[^"\\]|\\.)*)": "((?:[^"\\]|\\.)*)",$', re.M)


def columns(path: Path):
    match = BLOCK.search(path.read_text("utf-8"))
    assert match, f"{path.name}: catalogue not in the expected format"
    return dict(ENTRY.findall(match.group(1))), dict(ENTRY.findall(match.group(2)))


def test_catalogues_match():
    files = [p for p in MESSAGES.glob("*.ts") if p.name not in ("define.ts", "index.ts")]
    assert files
    seen: dict[str, str] = {}
    for path in files:
        pt, en = columns(path)
        assert pt.keys() == en.keys(), f"{path.name}: keys differ"
        for key in pt:
            assert key not in seen, f"{key} in both {seen.get(key)} and {path.name}"
            seen[key] = path.name
            assert pt[key].strip() and en[key].strip(), f"{key}: empty text"
            assert set(re.findall(r"\{(\w+)\}", pt[key])) == set(re.findall(r"\{(\w+)\}", en[key])), f"{key}: placeholders differ"
