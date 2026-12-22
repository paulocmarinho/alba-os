"""File search for the global search (Super+Space).

Keeps an index of the names in the home folder (without hidden folders), rebuilt in the
background at most every two minutes, so the search can answer while the user types.
"""

from __future__ import annotations

import os
import threading
import time
import unicodedata

from .http import route
from .paths import HOME

MAX_ENTRIES = 80_000
MAX_AGE = 120
SKIPPED_FOLDERS = {"node_modules", "__pycache__"}

_index: list[tuple[str, str, bool, float]] = []  # (normalised name, path, is folder, modified)
_built_at = 0.0
_lock = threading.Lock()
_rebuilding = False


def normalise(text: str) -> str:
    """Lower case without accents, so "musica" finds "Música"."""
    return "".join(c for c in unicodedata.normalize("NFD", text.lower()) if unicodedata.category(c) != "Mn")


def _rebuild() -> None:
    global _index, _built_at, _rebuilding
    entries: list[tuple[str, str, bool, float]] = []
    for root, folders, files in os.walk(HOME):
        folders[:] = [f for f in folders if not f.startswith(".") and f not in SKIPPED_FOLDERS]
        for name in folders:
            entries.append((normalise(name), os.path.join(root, name), True, 0.0))
        for name in files:
            if name.startswith("."):
                continue
            path = os.path.join(root, name)
            try:
                modified = os.stat(path).st_mtime
            except OSError:
                modified = 0.0
            entries.append((normalise(name), path, False, modified))
        if len(entries) >= MAX_ENTRIES:
            break
    with _lock:
        _index, _built_at, _rebuilding = entries, time.time(), False


def _ensure_index() -> None:
    global _rebuilding
    with _lock:
        stale = time.time() - _built_at > MAX_AGE
        empty = not _index
        thread = None
        if stale and not _rebuilding:
            _rebuilding = True
            thread = threading.Thread(target=_rebuild, daemon=True)
            thread.start()
    if empty and thread:
        thread.join(4)  # first search: wait a moment for the index


def find(term: str, limit: int = 12) -> list[dict]:
    query = normalise((term or "").strip())
    if len(query) < 2:
        return []
    _ensure_index()
    with _lock:
        index = _index
    hits = []
    for name, path, is_folder, modified in index:
        pos = name.find(query)
        if pos < 0:
            continue
        # starts with the term > starts a word > in the middle; recent files first
        rank = 0 if pos == 0 else 1 if not name[pos - 1].isalnum() else 2
        hits.append((rank, -modified, len(name), path, is_folder))
    hits.sort()
    return [{"path": p, "name": os.path.basename(p), "folder": f,
             "location": os.path.dirname(p).replace(str(HOME), "~", 1)} for _r, _m, _l, p, f in hits[:limit]]


@route("GET", "/api/search/files")
def search_files(query, _body):
    return {"files": find(query.get("q", ""))}
