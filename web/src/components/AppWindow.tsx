import { useRef, type ReactNode } from "react";
import type { Window } from "../context";
import { useT } from "../i18n";
import { screenHeight, screenWidth, toCss } from "../scale";

type Props = {
  window: Window;
  active: boolean;
  className?: string;
  frameless?: boolean;
  actions?: ReactNode;
  children: ReactNode;
  onFocus: () => void;
  onClose: () => void;
  onMinimize: () => void;
  onMaximize: () => void;
  onMove: (x: number, y: number) => void;
  onResize: (width: number, height: number) => void;
};

/** Alba's window frame (single-page desktop): drag by the bar, resize by the corner, Alba's
 *  controls on the left (three dots that take colour on hover). */
export function AppWindow({
  window: win,
  active,
  className = "",
  frameless = false,
  actions,
  children,
  onFocus,
  onClose,
  onMinimize,
  onMaximize,
  onMove,
  onResize,
}: Props) {
  const t = useT();
  const drag = useRef<{ dx: number; dy: number } | null>(null);

  function startDrag(e: React.PointerEvent<HTMLElement>) {
    if ((e.target as HTMLElement).closest("button, input, select, textarea, a")) return;
    if (win.maximized) return;
    onFocus();
    drag.current = { dx: toCss(e.clientX) - win.x, dy: toCss(e.clientY) - win.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function move(e: React.PointerEvent<HTMLElement>) {
    if (!drag.current) return;
    const x = Math.min(Math.max(toCss(e.clientX) - drag.current.dx, 40 - win.width), screenWidth() - 80);
    const y = Math.min(Math.max(toCss(e.clientY) - drag.current.dy, 0), screenHeight() - 120);
    onMove(x, y);
  }

  function release() {
    drag.current = null;
  }

  function startResize(e: React.PointerEvent<HTMLElement>) {
    e.stopPropagation();
    onFocus();
    const start = { x: toCss(e.clientX), y: toCss(e.clientY), width: win.width, height: win.height };
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const onPointerMove = (ev: PointerEvent) =>
      onResize(Math.max(380, start.width + toCss(ev.clientX) - start.x), Math.max(260, start.height + toCss(ev.clientY) - start.y));
    const onPointerUp = () => {
      target.removeEventListener("pointermove", onPointerMove);
      target.removeEventListener("pointerup", onPointerUp);
    };
    target.addEventListener("pointermove", onPointerMove);
    target.addEventListener("pointerup", onPointerUp);
  }

  const style: React.CSSProperties = win.maximized
    ? { left: 10, top: 10, right: 10, bottom: 86, zIndex: win.z }
    : { left: win.x, top: win.y, width: win.width, height: win.height, zIndex: win.z };

  return (
    <article
      className={`window app-window ${className} ${frameless ? "frameless" : ""} ${active ? "activated" : ""} ${win.minimized ? "minimized" : ""}`}
      style={style}
      onPointerDown={onFocus}
      aria-label={win.title}
    >
      {!frameless && (
        <header
          className="window-bar"
          onPointerDown={startDrag}
          onPointerMove={move}
          onPointerUp={release}
          onDoubleClick={(e) => {
            if (!(e.target as HTMLElement).closest("button")) onMaximize();
          }}
        >
          <div className="window-controls" role="group" aria-label={t("window.controls", { title: win.title })}>
            <button className="wc-close" onClick={onClose} aria-label={t("common.close")}>
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                <path d="M3 3l6 6M9 3l-6 6" />
              </svg>
            </button>
            <button className="wc-min" onClick={onMinimize} aria-label={t("window.minimize")}>
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                <path d="M2.5 6h7" />
              </svg>
            </button>
            <button className="wc-max" onClick={onMaximize} aria-label={win.maximized ? t("window.restore") : t("window.maximize")}>
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                <rect x="2.5" y="2.5" width="7" height="7" rx="2.2" />
              </svg>
            </button>
          </div>
          <span className="window-title">{win.title}</span>
          <div className="bar-right">{actions && <div className="window-actions">{actions}</div>}</div>
        </header>
      )}
      <div className="app-window-content">{children}</div>
      {!win.maximized && !frameless && <span className="resize-handle" onPointerDown={startResize} aria-hidden="true" />}
    </article>
  );
}
