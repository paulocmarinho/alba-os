/**
 * How the interface talks to Alba's shell (the process that draws the bar, dock, panels and
 * windows in the compositor) and to the other parts of the system (through the server).
 *
 * Outside the shell (a plain browser, tests) the shell calls do nothing and Alba uses the
 * single-page desktop instead.
 */
const params = new URLSearchParams(location.search);

export type SurfaceName = "wallpaper" | "bar" | "dock" | "overlay";

export const inShell = params.get("shell") === "1";
export const surface = params.get("surface") as SurfaceName | null;
/** The Alba app this page shows in its own window (alba-app), if any. */
export const standaloneApp = params.get("app");
export const initialProps: Record<string, any> = (() => {
  try {
    return JSON.parse(params.get("props") || "{}");
  } catch {
    return {};
  }
})();

type Listener = (m: any) => void;
const shellListeners = new Set<Listener>();
const queue: any[] = [];

declare global {
  interface Window {
    __alba?: { receive: (m: any) => void };
    webkit?: { messageHandlers?: { alba?: { postMessage: (m: any) => void } } };
  }
}

window.__alba = {
  receive: (m) => {
    if (shellListeners.size === 0) queue.push(m);
    shellListeners.forEach((fn) => fn(m));
  },
};

/** Send a message ({type, ...}) to the process that owns this page (the shell or an app window). */
export function toShell(m: { type: string } & Record<string, unknown>) {
  window.webkit?.messageHandlers?.alba?.postMessage(m);
}

export function fromShell(fn: Listener) {
  shellListeners.add(fn);
  queue.splice(0).forEach(fn);
  return () => {
    shellListeners.delete(fn);
  };
}

// ---------------------------------------------------------------- events between parts (server)
const eventListeners = new Set<Listener>();
let socket: WebSocket | null = null;
let pending: string[] = [];

let seenCommit: string | null = null;
let dropped = false;

/** After an update the server comes back with the new version: open pages reload by themselves
 *  (except Sleeve, so the music isn't cut; it gets the new version when reopened). */
function checkVersion() {
  fetch("/api/system", { headers: { "X-Alba-Token": params.get("t") || "" }, credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : null))
    .then((s) => {
      const commit = s?.commit ?? null;
      if (commit === null) return;
      if (seenCommit === null) seenCommit = commit;
      else if (commit !== seenCommit && standaloneApp !== "music") location.reload();
    })
    .catch(() => {});
}

function connect() {
  socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/events`);
  socket.onopen = () => {
    pending.forEach((text) => socket!.send(text));
    pending = [];
    if (dropped || seenCommit === null) checkVersion();
    dropped = false;
  };
  socket.onmessage = (e) => {
    try {
      const m = JSON.parse(e.data);
      eventListeners.forEach((fn) => fn(m));
    } catch {
      /* ignore malformed events */
    }
  };
  socket.onclose = () => {
    dropped = true;
    window.setTimeout(connect, 1500);
  };
}

export function onEvent(fn: Listener) {
  if (!socket) connect();
  eventListeners.add(fn);
  return () => {
    eventListeners.delete(fn);
  };
}

/** Publish an event ({type, ...}) to every other part of Alba (bar, dock, panels, apps). */
export function publishEvent(m: { type: string } & Record<string, unknown>) {
  if (!socket) connect();
  const text = JSON.stringify(m);
  if (socket!.readyState === WebSocket.OPEN) socket!.send(text);
  else pending.push(text);
}
