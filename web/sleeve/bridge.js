// Sleeve's bridge to Alba OS.
//
// In Alba, Sleeve runs in a frameless system window. This bridge replaces Sleeve's original
// bridge.js when Alba is built and talks to two sides:
//   - Alba's server (/api/music/...): library, covers, audio and Spotify (MPRIS);
//   - Alba's desktop (window.parent): drag, resize, minimize, maximize, close, mini player,
//     system theme, "now playing" in the Control Center.
// Messages to Sleeve (host.on) are the ones described in Sleeve's own bridge.js.
// Messages to Alba: {sleeve: {type: "ready" | "dragging" | "drag_end" | "window" | "local" |
// "choose_folder" | "toast" | "theme", ...}}. Messages from Alba: {alba: {type: "answer" |
// "theme" | "media-key" | "open", ...}}.

const listeners = [];
const emit = (m) => listeners.forEach((fn) => fn(m));
const params = new URLSearchParams(location.search);

// ---------- Theme: Sleeve's "Automatic" follows Alba's dark mode ----------
let dark = params.get('dark') === '1';
const themeListeners = new Set();
const themeQuery = {
  get matches() { return dark; },
  media: '(prefers-color-scheme: dark)',
  addEventListener: (_t, fn) => themeListeners.add(fn),
  removeEventListener: (_t, fn) => themeListeners.delete(fn),
  addListener: (fn) => themeListeners.add(fn),
  removeListener: (fn) => themeListeners.delete(fn),
  onchange: null,
};
const originalMatchMedia = window.matchMedia.bind(window);
window.matchMedia = (q) => (/prefers-color-scheme:\s*dark/.test(q) ? themeQuery : originalMatchMedia(q));

// ---------- Settings that only make sense on Windows are hidden ----------
const style = document.createElement('style');
style.textContent = `
  #pin-button { display: none !important; }
  .row:has([data-key="startup"]), .row:has([data-key="autoUpdate"]), .row:has([data-key="hiRes"]),
  .row:has([data-key="pinned"]) { display: none !important; }
  html, body { overscroll-behavior: none; }
  body { -webkit-user-select: none; user-select: none; }
  input { -webkit-user-select: text; user-select: text; }
`;
document.head.append(style);
document.addEventListener('contextmenu', (e) => e.preventDefault());

// ---------- Talking to Alba's server ----------
class ApiError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

async function api(method, route, body) {
  const r = await fetch(route, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(data.error?.code || 'generic');
  return data;
}

// ---------- Talking to Alba's desktop ----------
const toAlba = (msg) => window.parent !== window && window.parent.postMessage({ sleeve: msg }, location.origin);
const requests = new Map();
let nextRequest = 1;
function askAlba(msg) {
  const id = nextRequest++;
  return new Promise((resolve) => {
    requests.set(id, resolve);
    toAlba({ ...msg, request: id });
  });
}

/** The library path of an audio URL (/api/music/audio?path=…). */
function pathOf(url) {
  try {
    return new URL(url, location.origin).searchParams.get('path');
  } catch {
    return null;
  }
}

// ---------- Cover colours (for the "now playing" background) ----------
const SAVED_COLORS = 'sleeve-alba-colors';
let colors = {};
try { colors = JSON.parse(localStorage.getItem(SAVED_COLORS) || '{}'); } catch { colors = {}; }

function coverColor(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = c.height = 24;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0, 24, 24);
        const px = g.getImageData(0, 0, 24, 24).data;
        let r = 0, gr = 0, b = 0, weight = 0;
        for (let i = 0; i < px.length; i += 4) {
          const max = Math.max(px[i], px[i + 1], px[i + 2]);
          const min = Math.min(px[i], px[i + 1], px[i + 2]);
          const w = 1 + ((max - min) / 255) * 4; // vivid colours weigh more than greys
          r += px[i] * w; gr += px[i + 1] * w; b += px[i + 2] * w; weight += w;
        }
        const hex = (v) => Math.round(v / weight).toString(16).padStart(2, '0');
        resolve('#' + hex(r) + hex(gr) + hex(b));
      } catch { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

let lastLibrary = null;
const coverByTrack = new Map();

async function colorize(list) {
  let changed = false;
  for (const a of list) {
    if (!a.cover || a.color) continue;
    const key = a.cover;
    if (!(key in colors)) {
      colors[key] = await coverColor(a.cover);
      changed = true;
    }
    a.color = colors[key];
  }
  if (changed) {
    try { localStorage.setItem(SAVED_COLORS, JSON.stringify(colors)); } catch { /* no room: fine */ }
  }
  return changed;
}

async function deliverLibrary(data) {
  lastLibrary = data;
  coverByTrack.clear();
  const index = () => {
    for (const a of data.albums || []) for (const t of a.tracks) coverByTrack.set(`${t.title}\u0000${t.artist}`, { cover: a.cover, color: a.color, album: a.title });
  };
  for (const a of data.albums || []) if (a.cover && a.color === null && colors[a.cover]) a.color = colors[a.cover];
  index();
  emit({ type: 'library', ...data });
  if (await colorize(data.albums || [])) {
    index();
    emit({ type: 'library', ...data });
  }
}

async function load(rescan = false) {
  if (rescan) emit({ type: 'scan', count: 0 });
  const watch = setInterval(async () => {
    try { const s = await api('GET', '/api/music/scan'); if (s.scanning) emit({ type: 'scan', count: s.count }); } catch { /* ignore */ }
  }, 700);
  try {
    await deliverLibrary(await api(rescan ? 'POST' : 'GET', rescan ? '/api/music/rescan' : '/api/music/library'));
  } catch {
    emit({ type: 'library', albums: [], folders: [], scanning: false });
  } finally {
    clearInterval(watch);
  }
}

async function openFiles(paths) {
  if (!paths?.length) return;
  try {
    const { tracks } = await api('POST', '/api/music/open', { paths });
    for (const t of tracks) if (t.cover && !t.color) t.color = colors[t.cover] || (colors[t.cover] = await coverColor(t.cover));
    emit({ type: 'open', tracks });
  } catch { /* the file is gone or isn't audio */ }
}

// ---------- Spotify (when it's open in Alba) ----------
let previousSpotify = 'null';
const spotifyColors = {}; // Spotify cover -> colour (only while Sleeve is open)
async function watchSpotify() {
  try {
    const { info } = await api('GET', '/api/music/spotify');
    if (info?.cover && /^https:/.test(info.cover)) {
      // The cover goes through Alba's server: that way its colour can be read for the background
      const original = info.cover;
      info.cover = '/api/music/spotify-cover?url=' + encodeURIComponent(original);
      if (!(original in spotifyColors)) spotifyColors[original] = await coverColor(info.cover);
      info.color = spotifyColors[original];
    }
    const text = JSON.stringify(info);
    if (text !== previousSpotify) {
      previousSpotify = text;
      emit({ type: 'spotify', info });
    }
  } catch { /* server busy: try next time */ }
}

// ---------- Messages from the desktop ----------
window.addEventListener('message', (e) => {
  if (e.origin !== location.origin || !e.data?.alba) return;
  const m = e.data.alba;
  if (m.type === 'answer' && requests.has(m.request)) {
    requests.get(m.request)(m.value);
    requests.delete(m.request);
  } else if (m.type === 'theme') {
    if (dark !== !!m.dark) {
      dark = !!m.dark;
      themeListeners.forEach((fn) => fn({ matches: dark, media: themeQuery.media }));
    }
  } else if (m.type === 'media-key') {
    emit({ type: 'media-key', key: m.key });
  } else if (m.type === 'open') {
    openFiles(m.paths);
  }
});

// Drag and resize: while the button is held, the browser keeps sending mouse movement to this
// frame (even outside it). We pass the offset on to Alba.
let lastPointer = { x: 0, y: 0 };
let lastClick = { x: 0, y: 0 };
document.addEventListener('pointerdown', (e) => {
  lastPointer = { x: e.screenX, y: e.screenY };
  lastClick = { x: e.clientX, y: e.clientY };
}, true);
function followMouse() {
  const origin = { ...lastPointer };
  const move = (e) => {
    if (!(e.buttons & 1)) return release();
    toAlba({ type: 'dragging', dx: e.screenX - origin.x, dy: e.screenY - origin.y });
  };
  const release = () => {
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', release, true);
    window.removeEventListener('blur', release);
    toAlba({ type: 'drag_end' });
  };
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', release, true);
  window.addEventListener('blur', release);
}

let pinned = false;

// ---------- Updates: Sleeve ships inside Alba's updates ----------
// Every Alba package carries the newest Sleeve (build-info.json says which). "Check for updates"
// in Sleeve asks Alba; "Restart" installs the package and reloads the session.
let sleeveVersion = '';
async function checkUpdate(announce) {
  if (announce) emit({ type: 'update', state: 'checking', version: null, current: sleeveVersion });
  try {
    const r = await api('GET', '/api/update');
    sleeveVersion = r.current?.sleeve?.version || sleeveVersion;
    const current = r.current?.sleeve?.commit;
    const latest = r.latest?.sleeve;
    const hasNew = r.available && latest && latest.commit && latest.commit !== current;
    if (r.error && announce) emit({ type: 'update', state: 'error', version: null, current: sleeveVersion });
    else emit({ type: 'update', state: hasNew ? 'ready' : announce ? 'none' : 'idle', version: hasNew ? latest.version : null, current: sleeveVersion });
  } catch {
    emit({ type: 'update', state: announce ? 'error' : 'idle', version: null, current: sleeveVersion });
  }
}
async function installUpdate() {
  emit({ type: 'update', state: 'downloading', version: null, current: sleeveVersion });
  try {
    await api('POST', '/api/update', { parts: ['alba'] });
    await api('POST', '/api/reload', { after_update: true });
  } catch (e) {
    toAlba({ type: 'toast', code: e.code || 'generic' });
    emit({ type: 'update', state: 'error', version: null, current: sleeveVersion });
  }
}

export const host = {
  kind: 'alba',
  send: async (msg) => {
    switch (msg.type) {
      case 'ready': {
        const settings = await api('POST', '/api/music/settings', {}).catch(() => ({ pinned: false }));
        pinned = !!settings.pinned;
        emit({ type: 'settings', hiRes: false, startup: false, pinned, mini: false, autoUpdate: false });
        checkUpdate(false);
        await load();
        const open = params.get('open');
        if (open) openFiles(JSON.parse(open));
        toAlba({ type: 'ready' });
        watchSpotify();
        setInterval(watchSpotify, 1500);
        break;
      }
      case 'window':
        if (msg.action === 'drag' || msg.action === 'resize') followMouse();
        if (msg.action === 'pin') {
          pinned = !pinned;
          api('POST', '/api/music/settings', { pinned }).catch(() => {});
          emit({ type: 'settings', pinned });
        }
        toAlba({ ...msg, x: lastClick.x, y: lastClick.y });
        break;
      case 'spotify':
        await api('POST', '/api/music/spotify', { action: msg.action, position: msg.position }).catch(() => {});
        setTimeout(watchSpotify, 250);
        break;
      case 'volume':
        await api('POST', '/api/music/spotify', { action: 'volume', volume: msg.value }).catch(() => {});
        break;
      case 'artistPhotos':
        for (const artist of msg.artists || []) {
          const paths = (artist.urls || []).map(pathOf).filter(Boolean);
          const r = await api('POST', '/api/music/artist-photo', {
            name: artist.name, albums: artist.albums, tracks: artist.tracks, paths, online: msg.online,
          }).catch(() => ({}));
          emit({ type: 'artistPhoto', name: artist.name, url: r.url || null });
        }
        break;
      case 'loudness':
        for (const item of msg.items || []) {
          const path = pathOf(item.url);
          const r = path ? await api('POST', '/api/music/loudness', { path }).catch(() => ({})) : {};
          emit({ type: 'loudness', id: item.id, gain: Number.isFinite(r.gain) ? r.gain : null });
        }
        break;
      case 'repair':
        // In Alba the server already serves the repaired file; if it still didn't open, it can't be fixed
        emit({ type: 'repaired', id: msg.id, url: null });
        break;
      case 'lyrics': {
        // A library file: its path is in the audio URL
        const path = msg.url ? pathOf(msg.url) : null;
        const r = await api('POST', '/api/music/lyrics', {
          path, title: msg.title, artist: msg.artist, album: msg.album, duration: msg.duration, online: msg.online,
        }).catch(() => ({}));
        emit({ type: 'lyrics', key: msg.key, synced: r.synced || null, plain: r.plain || null });
        break;
      }
      case 'local': {
        const extra = coverByTrack.get(`${msg.title}\u0000${msg.artist}`) || {};
        toAlba({ type: 'local', title: msg.title, artist: msg.artist, playing: msg.playing, cover: extra.cover || null, color: extra.color || null });
        break;
      }
      case 'folders':
        if (msg.action === 'add') {
          const path = await askAlba({ type: 'choose_folder' });
          if (!path) break;
          emit({ type: 'scan', count: 0 });
          try { await deliverLibrary(await api('POST', '/api/music/folders', { action: 'add', path })); }
          catch (e) { toAlba({ type: 'toast', code: e.code || 'generic' }); emit({ type: 'library', ...(lastLibrary || { albums: [], folders: [] }), scanning: false }); }
        } else if (msg.action === 'remove') {
          await deliverLibrary(await api('POST', '/api/music/folders', { action: 'remove', path: msg.path }));
        } else if (msg.action === 'rescan') {
          await load(true);
        }
        break;
      case 'setting':
        if (msg.key === 'pinned') host.send({ type: 'window', action: 'pin' });
        break;
      case 'update':
        if (msg.action === 'restart') installUpdate();
        else checkUpdate(true);
        break;
      case 'theme':
        toAlba(msg);
        break;
    }
  },
  on: (fn) => listeners.push(fn),
};
