import { useEffect, useRef, useState } from "react";
import { AppIcon } from "./AppArt";
import { api, network, notifications, type Audio, type NetworkStatus } from "../api";
import { onEvent } from "../bridge";
import { type AppId, type Window, appName, clockTime, longDate, useAlba } from "../context";
import { useT } from "../i18n";
import { Icon, type IconName } from "./Icon";

export type PanelId = "control_center" | "sound" | "calendar" | "network";

/** The full menu bar: Alba menu on the left; status, long date and time on the right. */
export function MenuBar({
  activeName,
  panel,
  onPanel,
  menuOpen,
  onMenu,
}: {
  activeName: string;
  panel: PanelId | null;
  onPanel: (which: PanelId) => void;
  /** In the shell, the Alba menu opens in the overlay layer (the bar is only 36px tall). */
  menuOpen?: boolean;
  onMenu?: () => void;
}) {
  const t = useT();
  const { now, open, lock, power, system, settings } = useAlba();
  const [menu, setMenu] = useState(false);
  const [net, setNet] = useState<NetworkStatus | null>(null);
  const [unread, setUnread] = useState(0);
  const [audio, setAudio] = useState<Audio | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const refresh = () => {
      network.status().then(setNet).catch(() => {});
      api.audio().then(setAudio).catch(() => {});
    };
    refresh();
    notifications.list().then((s) => setUnread(s.unread)).catch(() => {});
    const stop = onEvent((m) => {
      if (m.type === "network" && m.network) setNet(m.network);
      if ((m.type === "notification" || m.type === "notifications") && typeof m.unread === "number") setUnread(m.unread);
    });
    const timer = window.setInterval(refresh, 10_000);
    return () => {
      window.clearInterval(timer);
      stop();
    };
  }, []);

  useEffect(() => {
    if (!menu) return;
    const outside = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setMenu(false);
    };
    window.addEventListener("pointerdown", outside);
    return () => window.removeEventListener("pointerdown", outside);
  }, [menu]);

  const item = (label: string, icon: IconName, action: () => void) => (
    <button
      role="menuitem"
      onClick={() => {
        setMenu(false);
        action();
      }}
    >
      <Icon name={icon} size={16} /> {label}
    </button>
  );

  const networkTitle = net?.wifi ? t("bar.wifi", { name: net.wifi.name }) : net?.wired ? t("bar.wired") : t("bar.offline");

  return (
    <header className="topbar">
      <nav className="app-menu" aria-label={t("bar.systemMenu")}>
        <div className="alba-menu" ref={ref}>
          <button className="brand-button" aria-label={t("bar.albaMenu")} aria-expanded={menu || !!menuOpen} onClick={() => (onMenu ? onMenu() : setMenu(!menu))}>
            <Icon name="logo" size={19} strokeWidth={1.6} />
          </button>
          {menu && (
            <div className="dropdown-menu" role="menu">
              {item(t("menu.about"), "info", () => open("settings", { section: "about" }))}
              {item(t("menu.settings"), "settings", () => open("settings"))}
              <hr />
              {!system.live && item(t("menu.lock"), "lock", lock)}
              {item(t("menu.restart"), "restart", () => power("restart"))}
              {item(t("menu.shutdown"), "power", () => power("shutdown"))}
            </div>
          )}
        </div>
        <strong>{activeName}</strong>
      </nav>
      <nav className="status-menu" aria-label={t("bar.status")}>
        <div className="status-pill">
          <button
            title={networkTitle}
            className={`${net?.online ? "" : "off"} ${panel === "network" ? "active" : ""}`}
            aria-label={t("bar.network")}
            onClick={() => onPanel("network")}
          >
            <Icon name={net?.wired && !net.wifi ? "ethernet" : "wifi"} size={18} />
          </button>
          {audio?.available && (
            <button
              title={audio.muted ? t("bar.muted") : t("bar.volume", { value: audio.volume })}
              className={`${audio.muted ? "off" : ""} ${panel === "sound" ? "active" : ""}`}
              aria-label={t("bar.sound")}
              onClick={() => onPanel("sound")}
            >
              <Icon name={audio.muted ? "mute" : "volume"} size={18} />
            </button>
          )}
          <button className={panel === "control_center" ? "active" : ""} aria-label={t("bar.controlCenter")} onClick={() => onPanel("control_center")}>
            <Icon name="control" size={20} />
          </button>
        </div>
        <button className={`date-time ${panel === "calendar" ? "active" : ""}`} aria-label={t("bar.calendar")} onClick={() => onPanel("calendar")}>
          <span>{longDate(now)}</span> {clockTime(now, settings.clock_24h)}
          {unread > 0 && panel !== "calendar" && <i className="notification-badge" aria-label={t("bar.newNotifications", { count: unread })} />}
        </button>
      </nav>
    </header>
  );
}

/** Dock with Alba's apps (single-page desktop); the dot marks an open app. */
export function Dock({ windows, onClick, live }: { windows: Window[]; onClick: (app: AppId | "trash") => void; live: boolean }) {
  const t = useT();
  const order: AppId[] = ["files", "music", "terminal", "notes", "settings"];
  if (live) order.push("installer");
  const isOpen = (app: AppId) => windows.some((w) => w.app === app);
  return (
    <nav className="dock" aria-label={t("dock.apps")}>
      {order.map((app) => (
        <button key={app} className={isOpen(app) ? "running" : ""} onClick={() => onClick(app)} data-label={appName(app)}>
          <AppIcon id={app} />
        </button>
      ))}
      <span className="dock-divider" />
      <button data-label={t("common.trash")} onClick={() => onClick("trash")}>
        <AppIcon id="trash" />
      </button>
    </nav>
  );
}

/** Sleeve's mark (two parallel lines), for the dock icon. */
export function SleeveMark() {
  return (
    <svg viewBox="0 0 120 120" width="30" height="30" aria-hidden="true">
      <g stroke="currentColor" strokeWidth="17" strokeLinecap="round">
        <line x1="30.2" y1="58.6" x2="74.2" y2="25.6" />
        <line x1="45.8" y1="94.4" x2="89.8" y2="61.4" />
      </g>
    </svg>
  );
}

