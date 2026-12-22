import { useEffect, useMemo, useRef, useState } from "react";
import { AppIcon } from "./AppArt";
import { type AppId, appName, dockItems, isAppId, useAlba } from "../context";
import { Icon } from "./Icon";
import { toShell } from "../bridge";
import { desktop } from "../api";
import { useT } from "../i18n";

/** An app that can be opened, as the shell lists it (Alba's apps and installed programs). */
export type LaunchableApp = {
  key: string;
  kind: "alba" | "external";
  app?: AppId;
  desktop?: string;
  name: string;
  icon?: string | null;
  keywords?: string;
};

export const withoutAccents = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Display name: Alba's apps in the interface's language, other programs as installed. */
export const launchableName = (a: LaunchableApp) => (a.kind === "alba" && a.app ? appName(a.app) : a.name);

export function LaunchableIcon({ app, small }: { app: LaunchableApp; small?: boolean }) {
  if (app.kind === "alba" && isAppId(app.app)) return <AppIcon id={app.app} className={small ? "small" : ""} />;
  if (small)
    return <span className="dock-icon external small">{app.icon ? <img src={app.icon} alt="" draggable={false} /> : <Icon name="grid" size={18} />}</span>;
  return <span className="dock-icon external">{app.icon ? <img src={app.icon} alt="" draggable={false} /> : <Icon name="grid" size={36} />}</span>;
}

/** Every app in a grid, with search: opens from the dock or with the Super key. */
export function Launchpad({ apps, open, close }: { apps: LaunchableApp[]; open: (a: LaunchableApp) => void; close: () => void }) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [menu, setMenu] = useState<{ app: LaunchableApp; x: number; y: number } | null>(null);
  const { settings, changeSettings } = useAlba();
  const pinned = dockItems(settings);
  const dockId = (a: LaunchableApp) => (a.kind === "alba" ? a.app : a.desktop) || a.key;
  const field = useRef<HTMLInputElement>(null);
  const list = useMemo(() => {
    const q = withoutAccents(query.trim());
    if (!q) return apps;
    return apps
      .map((a) => {
        const name = withoutAccents(launchableName(a));
        const score = name.startsWith(q) ? 0 : name.includes(q) ? 1 : withoutAccents(a.keywords || "").includes(q) ? 2 : -1;
        return { a, score };
      })
      .filter((x) => x.score >= 0)
      .sort((x, y) => x.score - y.score)
      .map((x) => x.a);
  }, [apps, query]);

  useEffect(() => {
    field.current?.focus();
  }, []);
  useEffect(() => setSelected(0), [query]);

  const onKey = (e: React.KeyboardEvent) => {
    const columns = Math.max(1, Math.floor((window.innerWidth * 0.8) / 132));
    if (e.key === "Escape") {
      e.preventDefault();
      if (query) setQuery("");
      else close();
    } else if (e.key === "Enter" && list[selected]) {
      open(list[selected]);
    } else if (e.key === "ArrowRight") {
      setSelected((s) => Math.min(list.length - 1, s + 1));
    } else if (e.key === "ArrowLeft") {
      setSelected((s) => Math.max(0, s - 1));
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelected((s) => Math.min(list.length - 1, s + columns));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelected((s) => Math.max(0, s - columns));
    }
  };

  return (
    <section className="launchpad" onPointerDown={(e) => e.target === e.currentTarget && close()} onKeyDown={onKey}>
      <label className="launchpad-search">
        <Icon name="search" size={16} />
        <input ref={field} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("launchpad.search")} aria-label={t("launchpad.search")} />
      </label>
      <div className="launchpad-grid" onPointerDown={(e) => e.target === e.currentTarget && close()}>
        {list.map((a, i) => (
          <button
            key={a.key}
            className={i === selected && query ? "chosen" : ""}
            onClick={() => open(a)}
            title={launchableName(a)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ app: a, x: e.clientX, y: e.clientY });
            }}
          >
            <LaunchableIcon app={a} />
            <span>{launchableName(a)}</span>
          </button>
        ))}
        {list.length === 0 && <p className="launchpad-empty">{t("launchpad.none")}</p>}
      </div>
      {menu && (
        <div className="launchpad-menu-backdrop" onPointerDown={() => setMenu(null)} onContextMenu={(e) => (e.preventDefault(), setMenu(null))}>
          <div className="dropdown-menu launchpad-menu" style={{ left: menu.x, top: menu.y }} onPointerDown={(e) => e.stopPropagation()}>
            <button onClick={() => (setMenu(null), open(menu.app))}>
              <Icon name="chevron" size={15} /> {t("common.open")}
            </button>
            {menu.app.app !== "installer" && (
              <button
                onClick={() => {
                  const id = dockId(menu.app);
                  setMenu(null);
                  changeSettings({ dock: pinned.includes(id) ? pinned.filter((p) => p !== id) : [...pinned, id] });
                }}
              >
                <Icon name="pin" size={15} /> {pinned.includes(dockId(menu.app)) ? t("dock.unpin") : t("dock.pin")}
              </button>
            )}
            {menu.app.app !== "installer" && (
              <button
                onClick={() => {
                  const a = menu.app;
                  setMenu(null);
                  desktop
                    .shortcut(a.kind === "alba" ? { alba_app: a.app } : { desktop: a.desktop })
                    .then(() => toShell({ type: "close_overlay" }))
                    .catch(() => {});
                }}
              >
                <Icon name="monitor" size={15} /> {t("launchpad.addToDesktop")}
              </button>
            )}
            {menu.app.kind === "external" ? (
              <button
                className="danger"
                onClick={() => {
                  setMenu(null);
                  toShell({ type: "open", app: "settings", props: { section: "apps", app: menu.app.name } });
                  close();
                }}
              >
                <Icon name="trash" size={15} /> {t("launchpad.uninstall")}
              </button>
            ) : (
              <span className="launchpad-menu-note">{t("launchpad.partOfAlba")}</span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
