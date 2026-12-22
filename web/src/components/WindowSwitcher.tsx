import { useEffect, useRef, useState } from "react";
import { AppIcon } from "./AppArt";
import { appName, isAppId, type AppId } from "../context";
import { fromShell, toShell } from "../bridge";
import { useT } from "../i18n";
import { Icon } from "./Icon";

/** A window in the Alt+Tab list, as the shell describes it. */
export type SwitcherWindow = {
  id: number;
  kind: "alba" | "external";
  app?: AppId;
  name: string;
  title: string;
  icon?: string | null;
  minimized: boolean;
};

function WindowIcon({ w }: { w: SwitcherWindow }) {
  if (w.kind === "alba" && isAppId(w.app)) return <AppIcon id={w.app} />;
  return <span className="dock-icon external">{w.icon ? <img src={w.icon} alt="" draggable={false} /> : <Icon name="grid" size={40} />}</span>;
}

const displayName = (w: SwitcherWindow) => (w.kind === "alba" && w.app ? appName(w.app) : w.name);

/** Alt+Tab: open windows, from the most recently used to the oldest. Releasing Alt chooses. */
export function WindowSwitcher({ windows, initial }: { windows: SwitcherWindow[]; initial: number }) {
  const t = useT();
  const [selected, setSelected] = useState(initial);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const move = (d: number) => setSelected((s) => (s + d + windows.length) % windows.length);
  const choose = (i = selectedRef.current) => windows[i] && toShell({ type: "switcher_go", id: windows[i].id });

  useEffect(
    () =>
      fromShell((m) => {
        if (m.type === "switcher_move") move(m.direction === -1 ? -1 : 1);
        if (m.type === "switcher_choose") choose();
      }),
    [windows],
  );

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        e.preventDefault();
        move(e.shiftKey ? -1 : 1);
      } else if (e.key === "ArrowRight") move(1);
      else if (e.key === "ArrowLeft") move(-1);
      else if (e.key === "Enter") choose();
      else if (e.key === "Escape") toShell({ type: "close_overlay" });
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === "Alt" || e.key === "Meta" || e.key === "Super" || e.key === "OS") choose();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [windows]);

  const current = windows[selected];
  return (
    <section className="switcher-backdrop" onPointerDown={(e) => e.target === e.currentTarget && toShell({ type: "close_overlay" })}>
      <div className="switcher" role="listbox" aria-label={t("switcher.title")}>
        <div className="switcher-icons">
          {windows.map((w, i) => (
            <button
              key={w.id}
              role="option"
              aria-selected={i === selected}
              className={`${i === selected ? "chosen" : ""} ${w.minimized ? "minimized" : ""}`}
              onPointerEnter={() => setSelected(i)}
              onClick={() => choose(i)}
              title={w.title || displayName(w)}
            >
              <WindowIcon w={w} />
            </button>
          ))}
        </div>
        {current && (
          <p className="switcher-title">
            <strong>{displayName(current)}</strong>
            {current.title && current.title !== displayName(current) && <span>{current.title}</span>}
          </p>
        )}
      </div>
    </section>
  );
}
