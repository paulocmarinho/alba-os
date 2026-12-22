import { useEffect, useRef } from "react";
import { files } from "../api";
import type { Window } from "../context";
import { useAlba } from "../context";
import { screenHeight, screenWidth, toCss } from "../scale";
import { inShell, onEvent, publishEvent, toShell } from "../bridge";
import { errorText, useT } from "../i18n";

/** Window control the single-page desktop hands to Sleeve (it draws its own title bar). */
export type WindowControl = {
  window: Window;
  focus: () => void;
  move: (x: number, y: number) => void;
  resize: (x: number, y: number, width: number, height: number) => void;
  minimize: () => void;
  maximize: () => void;
  close: () => void;
};

export type NowPlaying = { title: string; artist: string; playing: boolean; cover: string | null; color: string | null };
export type MusicOpenRequest = { paths: string[]; nonce: number };

// Sleeve is single-instance: keep its frame so the Control Center can send play/pause.
let currentFrame: HTMLIFrameElement | null = null;
export function musicCommand(key: "toggle" | "next" | "previous") {
  if (inShell && !currentFrame) return publishEvent({ type: "music_command", key });
  currentFrame?.contentWindow?.postMessage({ alba: { type: "media-key", key } }, location.origin);
}

const MIN_WIDTH = 360;
const MIN_HEIGHT = 96;

/** Messages Sleeve's window buttons send → messages for the shell's app window. */
const SHELL_WINDOW_ACTIONS: Record<string, string> = { drag: "move", resize: "resize", maximize: "maximize", minimize: "minimize", close: "close", mini: "mini" };

/**
 * Sleeve, Alba's music player (github.com/paulocmarinho/sleeve).
 * It runs in a frameless frame: the title bar, window buttons and borders are Sleeve's own, and
 * this component plays the window manager it expects.
 */
export function Music({ control, open }: { control: WindowControl | null; open?: MusicOpenRequest }) {
  const t = useT();
  const { settings, system, prompt, toast, setNowPlaying } = useAlba();
  const frame = useRef<HTMLIFrameElement>(null);
  const ctl = useRef(control);
  ctl.current = control;
  const playing = useRef(false);
  const ready = useRef(false);
  const pending = useRef<string[][]>([]);
  const beforeMini = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const dark = settings.theme === "dark";
  const initial = useRef({ dark, open: open?.paths });

  const send = (alba: Record<string, unknown>) => frame.current?.contentWindow?.postMessage({ alba }, location.origin);

  // Drag and resize: Sleeve passes on the mouse offset ("dragging") and Alba moves the window.
  const gesture = useRef<((dx: number, dy: number) => void) | null>(null);

  function startMove() {
    if (!ctl.current) return;
    const { window: w } = ctl.current;
    if (w.maximized) return;
    const x0 = w.x;
    const y0 = w.y;
    gesture.current = (dx, dy) =>
      ctl.current?.move(Math.min(Math.max(x0 + dx, 40 - w.width), screenWidth() - 80), Math.min(Math.max(y0 + dy, 0), screenHeight() - 60));
  }

  function startResize(edge: string) {
    if (!ctl.current) return;
    const w = ctl.current.window;
    if (w.maximized) return;
    const start = { x: w.x, y: w.y, width: w.width, height: w.height };
    gesture.current = (dx, dy) => {
      let { x, y, width, height } = start;
      if (edge.includes("right")) width = Math.max(MIN_WIDTH, start.width + dx);
      if (edge.includes("bottom")) height = Math.max(MIN_HEIGHT, start.height + dy);
      if (edge.includes("left")) {
        width = Math.max(MIN_WIDTH, start.width - dx);
        x = start.x + start.width - width;
      }
      if (edge.includes("top")) {
        height = Math.max(MIN_HEIGHT, start.height - dy);
        y = Math.max(0, start.y + start.height - height);
      }
      ctl.current?.resize(x, y, width, height);
    };
  }

  function toggleMini() {
    if (!ctl.current) return;
    const w = ctl.current.window;
    if (beforeMini.current) {
      const v = beforeMini.current;
      beforeMini.current = null;
      ctl.current.resize(v.x, v.y, v.width, v.height);
      return;
    }
    beforeMini.current = { x: w.x, y: w.y, width: w.width, height: w.height };
    if (w.maximized) ctl.current.maximize();
    ctl.current.resize(screenWidth() - 400, 20, 380, 100);
  }

  useEffect(() => {
    currentFrame = frame.current;
    const onMessage = async (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.origin !== location.origin) return;
      const m = e.data?.sleeve;
      if (!m) return;
      switch (m.type) {
        case "dragging":
          if (inShell) break;
          gesture.current?.(toCss(Number(m.dx) || 0), toCss(Number(m.dy) || 0));
          break;
        case "drag_end":
          gesture.current = null;
          break;
        case "ready":
          ready.current = true;
          for (const paths of pending.current.splice(0)) send({ type: "open", paths });
          break;
        case "window":
          if (inShell) {
            // A real window in the compositor: the system moves, resizes and closes it.
            toShell({ type: SHELL_WINDOW_ACTIONS[m.action] || String(m.action), edge: m.edge, x: m.x, y: m.y });
            break;
          }
          if (!ctl.current) break;
          ctl.current.focus();
          if (m.action === "drag") startMove();
          else if (m.action === "resize") startResize(String(m.edge || "bottomright"));
          else if (m.action === "minimize") ctl.current.minimize();
          else if (m.action === "maximize") {
            beforeMini.current = null;
            ctl.current.maximize();
          } else if (m.action === "mini") toggleMini();
          else if (m.action === "close") {
            // Like the Windows tray: while playing it only hides and the music keeps going.
            if (playing.current) ctl.current.minimize();
            else ctl.current.close();
          }
          break;
        case "local":
          playing.current = !!m.playing;
          setNowPlaying(m.title ? { title: m.title, artist: m.artist, playing: !!m.playing, cover: m.cover, color: m.color } : null);
          break;
        case "choose_folder": {
          const music = await files
            .places()
            .then((r) => r.places.find((p) => p.id === "music")?.path.replace(system.home, "~"))
            .catch(() => undefined);
          const path = await prompt({ title: t("music.addFolder"), text: t("music.folderPath"), value: music || "~", ok: t("music.add") });
          send({ type: "answer", request: m.request, value: path });
          break;
        }
        case "toast":
          toast(errorText({ code: m.code }));
          break;
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      if (currentFrame === frame.current) currentFrame = null;
      setNowPlaying(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    send({ type: "theme", dark });
  }, [dark]);

  useEffect(() => {
    if (!inShell) return;
    return onEvent((m) => m.type === "music_command" && send({ type: "media-key", key: m.key }));
  }, []);

  // Songs opened from Files while Sleeve is already open
  const lastNonce = useRef(open?.nonce ?? 0);
  useEffect(() => {
    if (!open || open.nonce === lastNonce.current) return;
    lastNonce.current = open.nonce;
    if (ready.current) send({ type: "open", paths: open.paths });
    else pending.current.push(open.paths);
  }, [open]);

  const query = new URLSearchParams({ host: "alba", dark: initial.current.dark ? "1" : "0", lang: settings.language });
  if (initial.current.open?.length) query.set("open", JSON.stringify(initial.current.open));

  return (
    <div className="sleeve-shell">
      <iframe ref={frame} className="sleeve-frame" src={`/apps/sleeve/index.html?${query}`} title="Sleeve" allow="autoplay" />
    </div>
  );
}
