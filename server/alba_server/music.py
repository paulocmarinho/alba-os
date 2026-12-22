"""Alba's music library, used by Sleeve (the system's music player).

Reads the music folders, the tags (with mutagen) and the covers (embedded in the file or from
the album folder), and delivers everything in the shape Sleeve's interface expects (see
web/sleeve/bridge.js). Spotify, when open, is read and controlled through MPRIS (playerctl).
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import threading
import time
import unicodedata
import urllib.parse
import urllib.request
from pathlib import Path

from .errors import bad_request, forbidden, not_found, ApiError
from .http import Request, raw_route, response, route
from .paths import CACHE_DIR, CONFIG_DIR, HOME, resolve, user_dir

try:  # mutagen ships with Alba OS; without it, titles come from the file name
    import mutagen
    from mutagen.flac import Picture
except ImportError:  # pragma: no cover
    mutagen = None
    Picture = None

AUDIO_EXTENSIONS = {".mp3", ".flac", ".m4a", ".aac", ".mp4", ".ogg", ".oga", ".opus", ".wav"}
AUDIO_TYPES = {".mp3": "audio/mpeg", ".flac": "audio/flac", ".m4a": "audio/mp4", ".aac": "audio/aac",
               ".mp4": "audio/mp4", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg", ".wav": "audio/wav"}
FOLDER_COVER_NAMES = ("cover", "folder", "front", "album", "capa", "albumart")
CACHE_VERSION = 3
TRACK_VERSION = 2  # 2: reads ReplayGain
DISC_FOLDER = re.compile(r"^(cd|dis[ck]o?|disc)\s*\d+$", re.IGNORECASE)
MAX_RANGE = 8 * 1024 * 1024
MAX_WHOLE_FILE = 256 * 1024 * 1024

CONFIG_FILE = CONFIG_DIR / "sleeve.json"
CACHE = CACHE_DIR / "sleeve"
COVERS = CACHE / "covers"
LYRICS = CACHE / "lyrics"
REPAIRED = CACHE / "repaired"
ARTISTS = CACHE / "artists"
LOUDNESS_FILE = CACHE / "loudness.json"
_lock = threading.Lock()
_scan = {"scanning": False, "count": 0}


# ---------------------------------------------------------------------------- settings
def _default_folder() -> str:
    folder = user_dir("MUSIC")
    return str(folder) if folder else str(HOME / "Music")


def load_settings() -> dict:
    settings = {"folders": [_default_folder()], "pinned": False}
    try:
        settings.update(json.loads(CONFIG_FILE.read_text("utf-8")))
    except (OSError, ValueError):
        pass
    settings["folders"] = [f for f in dict.fromkeys(settings.get("folders") or []) if isinstance(f, str)]
    return settings


def save_settings(settings: dict) -> None:
    CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_FILE.write_text(json.dumps(settings, ensure_ascii=False, indent=2), "utf-8")


def library_folders() -> list[Path]:
    return [Path(f) for f in load_settings()["folders"]]


def allowed(path: Path) -> bool:
    """Only play audio files inside the library folders, the home folder or mounted media."""
    try:
        real = path.resolve()
    except OSError:
        return False
    if real.suffix.lower() not in AUDIO_EXTENSIONS or not real.is_file():
        return False
    for root in [*library_folders(), HOME, Path("/run/media"), Path("/media"), Path("/mnt")]:
        try:
            real.relative_to(root.resolve())
            return True
        except (ValueError, OSError):
            continue
    return False


# ---------------------------------------------------------------------------- tags and covers
def _first(tags, *keys: str) -> str:
    if not tags:
        return ""
    for key in keys:
        try:
            value = tags.get(key)
        except Exception:  # noqa: BLE001 - mutagen tag objects vary by format
            value = None
        if value:
            value = value[0] if isinstance(value, list) else value
            return str(value).strip()
    return ""


def _number(text: str) -> int:
    try:
        return int(str(text).split("/")[0].strip() or 0)
    except ValueError:
        return 0


def _embedded_picture(path: Path) -> bytes | None:
    if mutagen is None:
        return None
    try:
        audio = mutagen.File(path)
    except Exception:  # noqa: BLE001
        return None
    if audio is None:
        return None
    try:
        if getattr(audio, "pictures", None):  # FLAC
            return audio.pictures[0].data
        tags = audio.tags
        if tags is None:
            return None
        if hasattr(tags, "getall"):  # MP3 (ID3)
            pictures = tags.getall("APIC")
            if pictures:
                front = [p for p in pictures if getattr(p, "type", 0) == 3]
                return (front or pictures)[0].data
        covr = tags.get("covr") if hasattr(tags, "get") else None  # M4A
        if covr:
            return bytes(covr[0])
        block = tags.get("metadata_block_picture") if hasattr(tags, "get") else None  # OGG/Opus
        if block and Picture is not None:
            return Picture(base64.b64decode(block[0])).data
    except Exception:  # noqa: BLE001
        return None
    return None


def _folder_cover(folder: Path) -> Path | None:
    try:
        images = [p for p in folder.iterdir() if p.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp") and p.is_file()]
    except OSError:
        return None
    for name in FOLDER_COVER_NAMES:
        for image in images:
            if image.stem.lower() == name:
                return image
    return images[0] if len(images) == 1 else None


def _decibels(value) -> float | None:
    """'-7.25 dB' -> -7.25"""
    if isinstance(value, list):
        value = value[0] if value else None
    if isinstance(value, bytes):
        value = value.decode("latin-1", "replace")
    match = re.search(r"[-+]?\d+(?:[.,]\d+)?", str(value or ""))
    return round(float(match.group(0).replace(",", ".")), 2) if match else None


def _replaygain(path: Path) -> tuple[float | None, float | None]:
    """ReplayGain of the track and of the album, in dB, from the tags (ID3, Vorbis/FLAC, MP4, APE)."""
    try:
        audio = mutagen.File(path)
    except Exception:  # noqa: BLE001
        return None, None
    tags = getattr(audio, "tags", None)
    if not tags:
        return None, None
    track = album = None
    try:
        if hasattr(tags, "getall"):  # ID3: TXXX:REPLAYGAIN_TRACK_GAIN
            for frame in tags.getall("TXXX"):
                desc = (frame.desc or "").lower()
                if desc == "replaygain_track_gain":
                    track = _decibels(frame.text)
                elif desc == "replaygain_album_gain":
                    album = _decibels(frame.text)
        else:
            for key, value in tags.items():
                k = str(key).lower()
                if k.endswith("replaygain_track_gain"):
                    track = _decibels(value)
                elif k.endswith("replaygain_album_gain"):
                    album = _decibels(value)
    except Exception:  # noqa: BLE001
        pass
    return track, album


def read_track(path: Path) -> dict:
    """Tags of one track (falling back to the file and folder names)."""
    info = {"title": "", "artist": "", "album_artist": "", "album": "", "number": 0, "disc": 1, "year": 0,
            "duration": 0.0, "gain": None, "album_gain": None, "v": TRACK_VERSION}
    if mutagen is not None:
        try:
            audio = mutagen.File(path, easy=True)
        except Exception:  # noqa: BLE001
            audio = None
        if audio is not None:
            tags = audio.tags
            info["title"] = _first(tags, "title")
            info["artist"] = _first(tags, "artist")
            info["album_artist"] = _first(tags, "albumartist")
            info["album"] = _first(tags, "album")
            info["number"] = _number(_first(tags, "tracknumber"))
            info["disc"] = _number(_first(tags, "discnumber")) or 1
            info["year"] = _number(_first(tags, "date", "originaldate")[:4])
            info["duration"] = float(getattr(getattr(audio, "info", None), "length", 0) or 0)
            info["gain"], info["album_gain"] = _replaygain(path)
    name = path.stem
    if not info["title"]:
        parts = name.split(" - ", 1)
        if len(parts) == 2 and parts[0].strip().isdigit():
            info["number"] = info["number"] or int(parts[0])
            name = parts[1]
        elif name[:2].isdigit() and len(name) > 3 and name[2] in " ._-":
            info["number"] = info["number"] or int(name[:2])
            name = name[3:]
        info["title"] = name.strip()
    if not info["album"]:
        info["album"] = path.parent.name
    if not info["artist"]:
        info["artist"] = info["album_artist"] or path.parent.parent.name
    return info


def _hash_id(text: str) -> str:
    return hashlib.sha1(text.encode("utf-8", "surrogateescape")).hexdigest()[:16]


def audio_url(path: Path) -> str:
    return "/api/music/audio?path=" + urllib.parse.quote(str(path))


def _store_cover(album_id: str, data: bytes | None, source: Path | None) -> str | None:
    COVERS.mkdir(parents=True, exist_ok=True)
    target = COVERS / album_id
    try:
        if data:
            target.write_bytes(data)
        elif source:
            shutil.copyfile(source, target)
        else:
            return None
    except OSError:
        return None
    return f"/api/music/cover?id={album_id}&v={int(target.stat().st_mtime)}"


# ---------------------------------------------------------------------------- library
def _read_cache() -> dict:
    try:
        data = json.loads((CACHE / "library.json").read_text("utf-8"))
        if data.get("version") == CACHE_VERSION:
            return data.get("tracks", {})
    except (OSError, ValueError):
        pass
    return {}


def _write_cache(tracks: dict) -> None:
    CACHE.mkdir(parents=True, exist_ok=True)
    tmp = CACHE / "library.json.tmp"
    tmp.write_text(json.dumps({"version": CACHE_VERSION, "tracks": tracks}, ensure_ascii=False), "utf-8")
    tmp.replace(CACHE / "library.json")


def _audio_files(roots: list[Path]):
    seen = set()
    for root in roots:
        if not root.is_dir():
            continue
        for folder, subfolders, names in os.walk(root, followlinks=False):
            subfolders[:] = [s for s in subfolders if not s.startswith(".")]
            for name in names:
                path = Path(folder) / name
                if path.suffix.lower() in AUDIO_EXTENSIONS and str(path) not in seen:
                    seen.add(str(path))
                    yield path


def library(rescan: bool = False) -> dict:
    """Albums built from the folders. The cache means only changed files are read again."""
    with _lock:
        _scan.update(scanning=True, count=0)
        try:
            settings = load_settings()
            cache = {} if rescan else _read_cache()
            tracks: dict[str, dict] = {}
            for path in _audio_files([Path(f) for f in settings["folders"]]):
                try:
                    st = path.stat()
                except OSError:
                    continue
                old = cache.get(str(path))
                if old and old.get("mtime") == st.st_mtime and old.get("size") == st.st_size \
                        and old.get("v", 1) >= TRACK_VERSION:
                    tracks[str(path)] = old
                else:
                    tracks[str(path)] = {"mtime": st.st_mtime, "size": st.st_size, **read_track(path)}
                _scan["count"] += 1
            _write_cache(tracks)

            albums: dict[str, dict] = {}
            for path_text, t in tracks.items():
                path = Path(path_text)
                # An album = the same album name in the same folder (CD1/CD2 count as the folder above)
                album_folder = path.parent.parent if DISC_FOLDER.match(path.parent.name) else path.parent
                album_id = _hash_id(f"{t['album'].lower()}|{album_folder}")
                album = albums.get(album_id)
                if album is None:
                    album = albums[album_id] = {
                        "id": album_id, "title": t["album"], "artist": "", "year": t["year"] or None, "color": None,
                        "added": 0, "cover": None, "tracks": [],
                        "_folder": path.parent, "_artists": set(), "_album_artist": "", "_first_tracks": []}
                album["_artists"].add(t["artist"])
                if t["album_artist"] and not album["_album_artist"]:
                    album["_album_artist"] = t["album_artist"]
                album["added"] = max(album["added"], int(t["mtime"]))
                if t["year"] and not album["year"]:
                    album["year"] = t["year"]
                if len(album["_first_tracks"]) < 3:  # embedded cover: look at the first tracks
                    album["_first_tracks"].append(path)
                album["tracks"].append({
                    "id": _hash_id(path_text), "title": t["title"], "artist": t["artist"], "number": t["number"] or 0,
                    "disc": t["disc"] or 1, "duration": round(t["duration"], 2), "url": audio_url(path),
                    "gain": t.get("gain"), "albumGain": t.get("album_gain")})

            result = []
            for album in albums.values():
                artists = sorted(a for a in album["_artists"] if a)
                # "various" is translated by Sleeve's interface
                album["artist"] = album["_album_artist"] or (artists[0] if len(artists) == 1 else
                                                             "Various Artists" if artists else "")
                cover = COVERS / album["id"]
                if cover.exists() and not rescan:
                    album["cover"] = f"/api/music/cover?id={album['id']}&v={int(cover.stat().st_mtime)}"
                else:
                    embedded = next((pic for pic in map(_embedded_picture, album["_first_tracks"]) if pic), None)
                    album["cover"] = _store_cover(album["id"], embedded, _folder_cover(album["_folder"]))
                album["tracks"].sort(key=lambda t: (t["disc"], t["number"] or 999, t["title"].lower()))
                for key in ("_folder", "_artists", "_album_artist", "_first_tracks"):
                    album.pop(key, None)
                result.append(album)
            result.sort(key=lambda a: -a["added"])
            return {"albums": result, "folders": settings["folders"], "scanning": False}
        finally:
            _scan["scanning"] = False


def opened_tracks(paths: list[str]) -> list[dict]:
    """Tracks opened from the system (double click in Files), even outside the library."""
    result = []
    for text in paths:
        path = Path(text)
        if not allowed(path):
            continue
        t = read_track(path)
        cover = _store_cover(_hash_id("loose|" + str(path)), _embedded_picture(path), _folder_cover(path.parent))
        result.append({"id": _hash_id(str(path)), "title": t["title"], "artist": t["artist"], "album": t["album"],
                       "cover": cover, "color": None, "duration": round(t["duration"], 2), "url": audio_url(path),
                       "number": t["number"] or 1, "gain": t.get("gain"), "albumGain": t.get("album_gain")})
    return result


def image_type(data: bytes) -> str:
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return "application/octet-stream"


# ---------------------------------------------------------------------------- Spotify (MPRIS)
def _playerctl(*args: str, timeout: float = 1.5) -> str | None:
    if not shutil.which("playerctl"):
        return None
    try:
        result = subprocess.run(["playerctl", "-p", "spotify", *args], capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return result.stdout.strip() if result.returncode == 0 else None


def spotify_status() -> dict | None:
    status = _playerctl("status")
    if not status or status == "Stopped":
        return None
    line = _playerctl("metadata", "--format",
                      "{{title}}\t{{artist}}\t{{album}}\t{{mpris:artUrl}}\t{{mpris:length}}\t{{position}}\t{{volume}}")
    if not line:
        return None
    title, artist, album, cover, length, position, volume = (line.split("\t") + [""] * 7)[:7]

    def seconds(micro: str) -> float:
        try:
            return int(float(micro)) / 1_000_000
        except ValueError:
            return 0

    try:
        level = float(volume)
    except ValueError:
        level = 1.0
    return {"title": title, "artist": artist, "album": album, "cover": large_spotify_cover(cover) or None,
            "color": None, "playing": status == "Playing", "position": seconds(position), "duration": seconds(length),
            "canSeek": True, "canPrevious": True, "canNext": True, "source": "Spotify", "volume": level}


def spotify_control(action: str, position: float | None = None, volume: float | None = None) -> bool:
    if action == "toggle":
        return _playerctl("play-pause") is not None
    if action in ("pause", "next", "previous"):
        return _playerctl(action) is not None
    if action == "seek" and position is not None:
        return _playerctl("position", str(max(0.0, float(position)))) is not None
    if action == "volume" and volume is not None:
        return _playerctl("volume", str(min(1.0, max(0.0, float(volume))))) is not None
    return False


# Spotify's MPRIS cover is 300 px; the same image exists at 640 px on Spotify's CDN.
_SMALL_SPOTIFY_SIZES = ("ab67616d00001e02", "ab67616d00004851")
_COVER_HOSTS = ("i.scdn.co", "mosaic.scdn.co", "image-cdn-ak.spotifycdn.com", "image-cdn-fa.spotifycdn.com")
_spotify_covers: dict[str, tuple[bytes, str]] = {}


def large_spotify_cover(url: str) -> str:
    if not url:
        return ""
    url = url.replace("https://open.spotify.com/image/", "https://i.scdn.co/image/")
    for small in _SMALL_SPOTIFY_SIZES:
        url = url.replace("/image/" + small, "/image/ab67616d0000b273")
    return url


def fetch_spotify_cover(url: str) -> tuple[bytes, str]:
    """Download Spotify's cover through the server, so Sleeve can read its colour (same origin)."""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "https" or parts.hostname not in _COVER_HOSTS:
        raise bad_request("cover_host_not_allowed")
    if url in _spotify_covers:
        return _spotify_covers[url]
    request = urllib.request.Request(url, headers={"User-Agent": "AlbaOS-Sleeve"})
    with urllib.request.urlopen(request, timeout=8) as r:
        data = r.read(4 * 1024 * 1024)
    kind = image_type(data)
    if not kind.startswith("image/"):
        raise bad_request("not_an_image")
    if len(_spotify_covers) > 40:
        _spotify_covers.pop(next(iter(_spotify_covers)))
    _spotify_covers[url] = (data, kind)
    return data, kind


# ---------------------------------------------------------------------------- FLAC files Chromium refuses
# Some FLAC files play in any player but the web engine refuses the whole file because of a tag
# defect: a picture block without the image type, or ID3 tags before the FLAC stream. The audio is
# served without those pieces (a copy in ~/.cache/alba/sleeve/repaired); the original is untouched.
_playable: dict[tuple, Path] = {}


def _picture_block_ok(data: bytes) -> bool:
    if len(data) < 32:
        return False
    size = int.from_bytes(data[4:8], "big")
    return 0 < size and 8 + size <= len(data)


def playable_file(path: Path) -> Path:
    if path.suffix.lower() != ".flac":
        return path
    try:
        st = path.stat()
    except OSError:
        return path
    key = (str(path), st.st_size, st.st_mtime_ns)
    if key in _playable:
        return _playable[key]
    target = REPAIRED / (_hash_id("|".join(map(str, key))) + ".flac")
    result = path
    try:
        if target.is_file():
            result = target
        else:
            with open(path, "rb") as f:
                head = f.read(10)
                changed = False
                if head[:3] == b"ID3":
                    size = (head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9]
                    f.seek(10 + size + (10 if head[5] & 0x10 else 0))
                    head = f.read(4)
                    changed = True
                else:
                    f.seek(4)
                if head[:4] == b"fLaC":
                    blocks, last = [], False
                    while not last:
                        h = f.read(4)
                        if len(h) < 4:
                            break
                        last = bool(h[0] & 0x80)
                        block_type = h[0] & 0x7F
                        data = f.read(int.from_bytes(h[1:4], "big"))
                        if block_type == 6 and not _picture_block_ok(data):
                            changed = True
                            continue
                        blocks.append((block_type, data))
                    if changed and blocks and blocks[0][0] == 0:
                        REPAIRED.mkdir(parents=True, exist_ok=True)
                        tmp = target.with_suffix(".tmp")
                        with open(tmp, "wb") as out:
                            out.write(b"fLaC")
                            for i, (block_type, data) in enumerate(blocks):
                                flag = 0x80 if i == len(blocks) - 1 else 0
                                out.write(bytes([block_type | flag]) + len(data).to_bytes(3, "big"))
                                out.write(data)
                            shutil.copyfileobj(f, out, 1024 * 1024)
                        tmp.replace(target)
                        result = target
    except OSError:
        result = path
    _playable[key] = result
    return result


# ---------------------------------------------------------------------------- loudness ("same volume for every song")
_loudness: dict | None = None
_loudness_lock = threading.Lock()


def measured_gain(path_text: str) -> float | None:
    """Measure loudness (EBU R128, with ffmpeg) and return the gain in ReplayGain terms (target -18 LUFS)."""
    global _loudness
    path = Path(path_text)
    if not allowed(path) or not shutil.which("ffmpeg"):
        return None
    try:
        st = path.stat()
    except OSError:
        return None
    key = f"{path}|{st.st_size}|{st.st_mtime_ns}"
    with _loudness_lock:  # one file at a time
        if _loudness is None:
            try:
                _loudness = json.loads(LOUDNESS_FILE.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                _loudness = {}
        if key in _loudness:
            return _loudness[key]
        try:
            result = subprocess.run(
                ["nice", "-n", "15", "ffmpeg", "-nostats", "-hide_banner", "-i", str(path), "-map", "0:a:0",
                 "-af", "ebur128=framelog=quiet", "-f", "null", "-"], capture_output=True, text=True, timeout=180)
            lines = [line.strip() for line in result.stderr.splitlines() if line.strip().startswith("I:")]
            match = re.search(r"-?\d+(?:\.\d+)?", lines[-1]) if lines else None
            gain = round(-18 - float(match.group(0)), 2) if match and float(match.group(0)) > -70 else None
        except (OSError, subprocess.SubprocessError):
            gain = None
        _loudness[key] = gain
        try:
            LOUDNESS_FILE.parent.mkdir(parents=True, exist_ok=True)
            LOUDNESS_FILE.write_text(json.dumps(_loudness), encoding="utf-8")
        except OSError:
            pass
        return gain


# ---------------------------------------------------------------------------- artist photos
# First an artist.jpg in the album folder or the one above; otherwise Deezer (no key, 1000 px), only
# if some album or song of the library is in that artist's discography (avoids namesakes).
_deezer_lock = threading.Lock()


def _normalise(text: str) -> str:
    s = re.sub(r"\(.*?\)|\[.*?\]|\b(feat|ft)\.?\s.*$", " ", (text or "").lower())
    s = "".join(c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn")
    return re.sub(r"\s+", " ", "".join(c if c.isalnum() else " " for c in s)).strip()


def _similar(remote: str, local: set[str]) -> bool:
    if not remote:
        return False
    return remote in local or any(len(x) >= 4 and len(remote) >= 4 and (x in remote or remote in x) for x in local)


def _deezer(url: str):
    request = urllib.request.Request(url, headers={"User-Agent": "Sleeve-AlbaOS (+https://github.com/paulocmarinho/sleeve)"})
    with urllib.request.urlopen(request, timeout=10) as r:
        data = json.loads(r.read().decode("utf-8"))
    return None if isinstance(data, dict) and "error" in data else data


def artist_photo(name: str, albums: list, tracks: list, paths: list, online: bool) -> str | None:
    """File name of the photo in ARTISTS (served by /api/music/artist), or None."""
    key = _hash_id(name.lower())
    for text in paths:
        path = Path(text)
        if not allowed(path):
            continue
        for folder in (path.parent, path.parent.parent):
            for file_name in ("artist.jpg", "artist.jpeg", "artist.png"):
                source = folder / file_name
                if source.is_file():
                    ARTISTS.mkdir(parents=True, exist_ok=True)
                    target = ARTISTS / f"{key}-local{source.suffix.lower()}"
                    if not target.exists() or target.stat().st_mtime < source.stat().st_mtime:
                        shutil.copyfile(source, target)
                    return target.name
    saved = ARTISTS / f"{key}.jpg"
    if saved.is_file():
        return saved.name
    if not online:
        return None
    none_marker = ARTISTS / f"{key}.none"
    if none_marker.is_file() and time.time() - none_marker.stat().st_mtime < 14 * 86400:
        return None
    with _deezer_lock:  # one artist at a time, to stay within Deezer's rate limit
        try:
            photo = _deezer_photo(name, albums, tracks)
        except Exception:  # noqa: BLE001 - offline: try again later
            return None
        finally:
            time.sleep(0.12)
    ARTISTS.mkdir(parents=True, exist_ok=True)
    if not photo:
        none_marker.write_text("")
        return None
    saved.write_bytes(photo)
    return saved.name


def _deezer_photo(name: str, albums: list, tracks: list) -> bytes | None:
    wanted = _normalise(name)
    found = _deezer("https://api.deezer.com/search/artist?limit=8&q=" + urllib.parse.quote(name)) or {}
    candidates = [a for a in found.get("data", []) if _normalise(a.get("name", "")) == wanted][:3]
    local_albums = {x for x in map(_normalise, albums) if x}
    local_tracks = {x for x in map(_normalise, tracks) if x}
    for artist in candidates:
        photo = artist.get("picture_xl") or ""
        if not photo or "/artist//" in photo:  # generic image of artists without a photo
            continue
        discography = _deezer(f"https://api.deezer.com/artist/{artist['id']}/albums?limit=100") or {}
        matches = any(_similar(_normalise(x.get("title", "")), local_albums) for x in discography.get("data", []))
        if not matches:
            top = _deezer(f"https://api.deezer.com/artist/{artist['id']}/top?limit=50") or {}
            matches = any(_similar(_normalise(x.get("title", "")), local_tracks) for x in top.get("data", []))
        if matches:
            request = urllib.request.Request(photo, headers={"User-Agent": "Sleeve-AlbaOS"})
            with urllib.request.urlopen(request, timeout=10) as r:
                data = r.read(8 * 1024 * 1024)
            return data if len(data) > 1000 else None
    return None


# ---------------------------------------------------------------------------- lyrics
def _embedded_lyrics(path: Path) -> str:
    if mutagen is None:
        return ""
    try:
        audio = mutagen.File(path)
    except Exception:  # noqa: BLE001
        return ""
    tags = getattr(audio, "tags", None)
    if not tags:
        return ""
    try:
        if hasattr(tags, "getall"):  # MP3 (ID3)
            return next((str(f.text) for f in tags.getall("USLT") if str(f.text).strip()), "")
        if hasattr(tags, "get"):
            for key in ("\xa9lyr", "lyrics", "LYRICS", "unsyncedlyrics", "UNSYNCEDLYRICS"):
                value = tags.get(key)
                if value:
                    value = value[0] if isinstance(value, list) else value
                    if str(value).strip():
                        return str(value)
    except Exception:  # noqa: BLE001
        return ""
    return ""


def _wrap_lyrics(text: str) -> dict | None:
    if not text or not text.strip():
        return None
    synced = re.search(r"^\s*\[\d+:\d+", text, re.MULTILINE) is not None
    return {"synced": text, "plain": None} if synced else {"synced": None, "plain": text}


def _lrclib(endpoint: str, params: dict):
    url = "https://lrclib.net/api/" + endpoint + "?" + urllib.parse.urlencode(params)
    request = urllib.request.Request(url, headers={"User-Agent": "Sleeve-AlbaOS (+https://github.com/paulocmarinho/sleeve)"})
    try:
        with urllib.request.urlopen(request, timeout=8) as r:
            return json.loads(r.read().decode("utf-8"))
    except Exception:  # noqa: BLE001 - 404 = not found; offline = not found
        return None


def _from_lrclib(item) -> dict | None:
    if not isinstance(item, dict):
        return None
    synced = (item.get("syncedLyrics") or "").strip() or None
    plain = (item.get("plainLyrics") or "").strip() or None
    if not synced and not plain:
        return None
    return {"synced": synced, "plain": None if synced else plain}


def lyrics(path_text: str | None, title: str, artist: str, album: str, duration: int, online: bool) -> dict:
    """Lyrics: a .lrc next to the file, lyrics stored in the file, and (if allowed) LRCLIB."""
    if path_text:
        path = Path(path_text)
        if allowed(path):
            lrc = path.with_suffix(".lrc")
            try:
                if lrc.is_file():
                    found = _wrap_lyrics(lrc.read_text(encoding="utf-8", errors="replace"))
                    if found:
                        return found
            except OSError:
                pass
            found = _wrap_lyrics(_embedded_lyrics(path))
            if found:
                return found
    if not online or not title.strip():
        return {"synced": None, "plain": None}
    cached = LYRICS / (_hash_id(f"{artist}|{title}|{album}".lower()) + ".json")
    try:
        return json.loads(cached.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        pass
    params: dict = {"track_name": title, "artist_name": artist}
    if album:
        params["album_name"] = album
    if duration > 0:
        params["duration"] = duration
    found = _from_lrclib(_lrclib("get", params))
    if not found:
        main_artist = re.split(r",|&| feat\.? | ft\.? | x ", artist, flags=re.IGNORECASE)[0].strip()
        candidates = _lrclib("search", {"track_name": title, "artist_name": main_artist}) or []
        close = [x for x in candidates if isinstance(x, dict)
                 and (duration <= 0 or abs(float(x.get("duration") or duration) - duration) <= 4)]
        chosen = next((x for x in close if x.get("syncedLyrics")), None) or next((x for x in close if x.get("plainLyrics")), None)
        found = _from_lrclib(chosen)
    if found:
        try:
            LYRICS.mkdir(parents=True, exist_ok=True)
            cached.write_text(json.dumps(found), encoding="utf-8")
        except OSError:
            pass
        return found
    return {"synced": None, "plain": None}


# ---------------------------------------------------------------------------- routes
@route("GET", "/api/music/library")
def get_library(_query, _body):
    return library()


@route("POST", "/api/music/rescan")
def rescan(_query, _body):
    return library(rescan=True)


@route("GET", "/api/music/scan")
def scan_status(_query, _body):
    return dict(_scan)


@route("POST", "/api/music/folders")
def change_folders(_query, body):
    settings = load_settings()
    action = body.get("action")
    if action == "add":
        folder = resolve(str(body.get("path", "")))
        if not folder.is_dir():
            raise bad_request("not_a_folder")
        if str(folder) not in settings["folders"]:
            settings["folders"].append(str(folder))
    elif action == "remove":
        settings["folders"] = [f for f in settings["folders"] if f != body.get("path")]
    else:
        raise bad_request("unknown_action", action=action)
    save_settings(settings)
    return library()


@route("POST", "/api/music/open")
def open_tracks(_query, body):
    return {"tracks": opened_tracks([str(p) for p in body.get("paths", [])][:500])}


@route("GET", "/api/music/spotify")
def get_spotify(_query, _body):
    return {"info": spotify_status()}


@route("POST", "/api/music/spotify")
def control_spotify(_query, body):
    return {"ok": spotify_control(str(body.get("action", "")), body.get("position"), body.get("volume"))}


@route("POST", "/api/music/settings")
def change_settings(_query, body):
    settings = load_settings()
    if "pinned" in body:
        settings["pinned"] = bool(body["pinned"])
    save_settings(settings)
    return {"pinned": settings["pinned"]}


@route("POST", "/api/music/lyrics")
def get_lyrics(_query, body):
    return lyrics(str(body.get("path") or "") or None, str(body.get("title", "")), str(body.get("artist", "")),
                  str(body.get("album", "")), int(float(body.get("duration") or 0)), bool(body.get("online", True)))


@route("POST", "/api/music/artist-photo")
def get_artist_photo(_query, body):
    name = artist_photo(str(body.get("name", "")), list(body.get("albums") or [])[:30],
                        list(body.get("tracks") or [])[:40], [str(x) for x in (body.get("paths") or [])][:5],
                        bool(body.get("online", True)))
    return {"url": f"/api/music/artist?f={urllib.parse.quote(name)}" if name else None}


@route("POST", "/api/music/loudness")
def get_loudness(_query, body):
    return {"gain": measured_gain(str(body.get("path") or ""))}


@raw_route("GET", "/api/music/cover")
def album_cover(request: Request) -> bytes:
    album_id = request.query.get("id", "")
    path = COVERS / album_id if album_id.isalnum() else None
    if path is None or not path.is_file():
        raise not_found("no_cover")
    data = path.read_bytes()
    return response(200, data, image_type(data))


@raw_route("GET", "/api/music/artist")
def artist_image(request: Request) -> bytes:
    path = ARTISTS / Path(request.query.get("f", "")).name
    if not path.is_file():
        raise not_found("no_photo")
    data = path.read_bytes()
    return response(200, data, image_type(data[:16]), ["Cache-Control: max-age=86400"])


@raw_route("GET", "/api/music/spotify-cover")
def spotify_cover(request: Request) -> bytes:
    try:
        data, kind = fetch_spotify_cover(request.query.get("url", ""))
    except ApiError:
        raise
    except Exception as e:  # noqa: BLE001 - offline
        raise ApiError(502, "cover_download_failed") from e
    return response(200, data, kind, ["Cache-Control: max-age=86400"])


@raw_route("GET", "/api/music/audio")
def audio(request: Request) -> bytes:
    """Audio with Range support, so the player can jump to any point of the song."""
    path = Path(request.query.get("path", ""))
    if not allowed(path):
        raise forbidden("file_not_playable")
    content_type = AUDIO_TYPES.get(path.suffix.lower(), "application/octet-stream")
    path = playable_file(path)  # a FLAC with broken tags is served repaired
    total = path.stat().st_size
    requested = request.headers.get("range", "")
    extra = ["Accept-Ranges: bytes"]
    if requested.startswith("bytes="):
        start_text, _, end_text = requested[6:].split(",")[0].partition("-")
        if start_text:
            start = int(start_text)
            end = int(end_text) if end_text else total - 1
        else:
            start, end = max(0, total - int(end_text or 0)), total - 1
        end = min(end, total - 1, start + MAX_RANGE - 1)
        if start >= total or start > end:
            return response(416, b"", content_type, [f"Content-Range: bytes */{total}"])
        with open(path, "rb") as f:
            f.seek(start)
            data = f.read(end - start + 1)
        return response(206, data, content_type, extra + [f"Content-Range: bytes {start}-{end}/{total}"])
    if total > MAX_WHOLE_FILE:
        raise ApiError(413, "file_too_large")
    return response(200, path.read_bytes(), content_type, extra)
