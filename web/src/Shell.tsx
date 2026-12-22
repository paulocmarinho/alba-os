import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AppIcon } from "./components/AppArt";
import { Desktop } from "./components/Desktop";
import { api, type Notification, type Settings, type SystemInfo } from "./api";
import { daylightColors, phaseOfDay } from "./daylight";
import { AlbaCtx, type AlbaContext, type AppId, type PowerAction, APPS, appName, dockItems, isAppId, useAlba } from "./context";
import { fromShell, initialProps, onEvent, publishEvent, standaloneApp, surface, toShell } from "./bridge";
import { errorText, language, setLanguage, tMaybe, useT } from "./i18n";
import { Settings as SettingsApp } from "./apps/Settings";
import { Files } from "./apps/Files";
import { Installer } from "./apps/Installer";
import { Store } from "./apps/Store";
import { Monitor } from "./apps/Monitor";
import { Music, type NowPlaying } from "./apps/Music";
import { Notes, Viewer } from "./apps/Notes";
import { Terminal } from "./apps/Terminal";
import { MenuBar, type PanelId } from "./components/MenuBar";
import { ControlCenter } from "./components/ControlCenter";
import { DialogBox, type DialogRequest } from "./components/Dialog";
import { Icon, type IconName } from "./components/Icon";
import { NotificationCard, NotificationCenter } from "./components/Notifications";
import { NetworkPanel } from "./components/NetworkPanel";
import { type SwitcherWindow, WindowSwitcher } from "./components/WindowSwitcher";
import { Search } from "./components/Search";
import { type LaunchableApp, Launchpad } from "./components/Launchpad";
import { CalendarPanel, SoundPanel } from "./components/Panels";
import { LockScreen } from "./components/LockScreen";
import { Wallpaper } from "./components/Wallpaper";
import { setScale } from "./scale";

/** A dock item, as the shell describes it. */
type DockItem = {
  key: string;
  kind: "alba" | "external";
  app?: AppId;
  desktop?: string;
  name: string;
  icon?: string | null;
  /** Id used to pin it to the dock (Alba app or .desktop file); null = can't be pinned. */
  pin?: string | null;
  windows: number[];
  active: boolean;
};
type WindowsState = { items: DockItem[]; extras: DockItem[]; active: { title: string; app: string } | null; live: boolean };
type ShellPanel = PanelId | "menu" | "dock" | "dialog";
type DockMenuData = { item: DockItem & { pinned: boolean }; x: number };
type Toast = { id: number; text: string; notification?: Notification };

/** Events from keyboard shortcuts and scripts (alba-send) reach the bar page, which passes them to the shell. */
const SHELL_EVENTS = new Set([
  "lock", "panel", "open", "item", "launch", "launchpad", "switcher", "search", "close_overlay", "activate_app", "dock_menu", "unlock_test",
]);

const itemName = (i: { kind: string; app?: string; name: string }) => (i.kind === "alba" && i.app ? appName(i.app) : i.name);

/**
 * Alba inside the compositor: each page is one part (wallpaper, bar, dock, overlay) or one app
 * alone in a real window.
 */
export function ShellApp() {
  const t = useT();
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(new Date());
  const [dialog, setDialog] = useState<DialogRequest | null>(null);
  const [nowPlaying, setNowPlayingState] = useState<NowPlaying | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastBox = useRef<HTMLDivElement>(null);

  const applySettings = useCallback((s: Settings) => {
    setSettings(s);
    setLanguage(s.language);
  }, []);

  useEffect(() => {
    const name = surface || standaloneApp;
    console.log(`[alba ${name}] starting ${innerWidth}x${innerHeight}`);
    window.addEventListener("error", (e) => console.log(`[alba ${name}] error: ${e.message} ${e.filename}:${e.lineno}`));
    Promise.all([api.system(), api.settings()])
      .then(([s, c]) => {
        console.log(`[alba ${name}] system loaded`);
        setSystem(s);
        applySettings(c.settings);
      })
      .catch((e) => {
        console.log(`[alba ${name}] failed: ${e.code}`);
        setError(errorText(e));
      });
    const timer = window.setInterval(() => setNow(new Date()), 5000);
    const stop = onEvent((m) => {
      if (m.type === "settings" && m.settings) {
        applySettings(m.settings);
        if (surface === "bar" || standaloneApp) toShell({ type: "scale" });
      } else if (m.type === "notification" && surface === "overlay" && m.show && m.notification) {
        const n = m.notification as Notification;
        const id = Date.now() + Math.random();
        setToasts((a) => [...a.slice(-3), { id, text: n.title, notification: n }]);
        window.setTimeout(() => setToasts((a) => a.filter((x) => x.id !== id)), 6000);
      } else if (m.type === "toast" && surface === "overlay") {
        // system toasts appear above everything
        const text = (m.key && tMaybe(m.key, m.params)) || (m.code && errorText({ code: m.code, params: m.params }));
        if (text) toast(text);
      } else if (m.type === "now_playing") {
        setNowPlayingState(m.data ?? null);
      } else if (surface === "bar" && SHELL_EVENTS.has(m.type)) {
        toShell(m);
      }
    });
    return () => {
      window.clearInterval(timer);
      stop();
    };
  }, []);

  useEffect(() => {
    if (system && settings) toShell({ type: "ready" });
  }, [!!system && !!settings]);

  useEffect(() => {
    if (settings && !surface) setScale(settings.scale);
  }, [settings?.scale]);

  // A dialog in the overlay (e.g. "Restart the computer?"): the layer must take clicks while it
  // is open, even if the menu that opened it has already closed.
  useEffect(() => {
    if (surface === "overlay") toShell({ type: "dialog", open: !!dialog });
  }, [!!dialog]);

  // In the overlay, notification toasts take clicks (the rest of the screen stays free).
  useEffect(() => {
    if (surface !== "overlay") return;
    const frame = window.requestAnimationFrame(() => {
      const el = toastBox.current;
      if (!el || !toasts.length) return toShell({ type: "toast_region", region: null });
      const r = el.getBoundingClientRect();
      toShell({ type: "toast_region", region: { x: r.left, y: r.top, width: r.width, height: r.height } });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [toasts]);

  const toast = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts((a) => [...a, { id, text }]);
    window.setTimeout(() => setToasts((a) => a.filter((x) => x.id !== id)), 3500);
  }, []);
  const confirm = useCallback(
    (o: { title: string; text?: string; ok?: string; danger?: boolean }) => new Promise<boolean>((resolve) => setDialog({ kind: "confirm", ...o, resolve })),
    [],
  );
  const prompt = useCallback(
    (o: { title: string; text?: string; value?: string; ok?: string; password?: boolean; danger?: boolean }) =>
      new Promise<string | null>((resolve) => setDialog({ kind: "prompt", ...o, resolve })),
    [],
  );
  const changeSettings = useCallback(
    async (changes: Partial<Settings>) => {
      setSettings((c) => (c ? { ...c, ...changes } : c));
      if (changes.language) setLanguage(changes.language);
      try {
        applySettings((await api.saveSettings(changes)).settings);
      } catch (e) {
        toast(errorText(e));
      }
    },
    [toast],
  );
  const power = useCallback(
    async (action: PowerAction) => {
      const ok = await confirm({
        title: action === "shutdown" ? t("power.confirmShutdown") : action === "logout" ? t("power.confirmLogout") : t("power.confirmRestart"),
        text: action === "logout" ? t("power.logoutHint") : t("power.saveFirst"),
        ok: action === "shutdown" ? t("power.shutdown") : action === "logout" ? t("power.logout") : t("power.restart"),
        danger: action === "shutdown",
      });
      if (ok) api.power(action).catch((e) => toast(errorText(e)));
    },
    [confirm, toast, t],
  );
  const setNowPlaying = useCallback((n: NowPlaying | null) => {
    setNowPlayingState(n);
    publishEvent({ type: "now_playing", data: n });
    toShell({ type: "playing", playing: !!n?.playing });
  }, []);

  const ctx: AlbaContext | null = useMemo(
    () =>
      system && settings
        ? {
            system,
            settings,
            now,
            changeSettings,
            open: (app: AppId, props: Record<string, any> = {}) => toShell({ type: "open", app, props }),
            close: () => toShell({ type: "close" }),
            renameWindow: (_id: number, title: string) => {
              document.title = title;
            },
            toast,
            confirm,
            prompt,
            lock: () => (surface ? toShell({ type: "lock" }) : publishEvent({ type: "lock" })),
            power,
            nowPlaying,
            setNowPlaying,
          }
        : null,
    [system, settings, now, changeSettings, toast, confirm, prompt, power, nowPlaying, setNowPlaying],
  );

  if (error)
    return (
      <main className="desktop shell shell-error">
        <p>{t("shell.cannotReachSystem", { error })}</p>
      </main>
    );
  if (!ctx || !settings || !system) return <main className="desktop shell" />;

  return (
    <AlbaCtx.Provider value={ctx}>
      <main
        className={`desktop shell shell-${surface || "app"} ${settings.theme === "dark" ? "dark" : ""}`}
        style={daylightColors(settings, now)}
        data-phase={phaseOfDay(now)}
      >
        {surface === "wallpaper" && <Wallpaper />}
        {surface === "wallpaper" && !system.live && <Desktop />}
        {surface === "bar" && <Bar />}
        {surface === "dock" && <ShellDock />}
        {surface === "overlay" && <Overlay />}
        {!surface && standaloneApp && <StandaloneApp app={standaloneApp} />}
        <div className="toasts" aria-live="polite" ref={toastBox}>
          {toasts.map((a) =>
            a.notification ? (
              <div key={a.id} className="toast toast-notification">
                <NotificationCard
                  n={{ ...a.notification, read: true }}
                  onClose={() => setToasts((x) => x.filter((y) => y.id !== a.id))}
                  onOpen={() => setToasts((x) => x.filter((y) => y.id !== a.id))}
                />
              </div>
            ) : (
              <div key={a.id} className="toast">
                {a.text}
              </div>
            ),
          )}
        </div>
        {dialog && <DialogBox d={dialog} close={() => setDialog(null)} />}
      </main>
    </AlbaCtx.Provider>
  );
}

function useWindowsState() {
  const [state, setState] = useState<WindowsState | null>(null);
  const [panel, setPanel] = useState<ShellPanel | null>(null);
  useEffect(
    () =>
      fromShell((m) => {
        if (m.type === "windows") setState(m);
        else if (m.type === "panel") setPanel(m.which ?? null);
      }),
    [],
  );
  return { state, panel };
}

function Bar() {
  const { state, panel } = useWindowsState();
  const active = state?.active;
  // Alba's own apps are named in the interface's language; other programs as the shell reports them.
  const activeItem = [...(state?.items ?? []), ...(state?.extras ?? [])].find((i) => i.active);
  return (
    <MenuBar
      activeName={activeItem ? itemName(activeItem) : active?.app || "Alba"}
      panel={panel as PanelId | null}
      menuOpen={panel === "menu"}
      onPanel={(which) => toShell({ type: "panel", which })}
      onMenu={() => toShell({ type: "panel", which: "menu" })}
    />
  );
}

function ItemIcon({ item }: { item: DockItem }) {
  if (item.kind === "alba" && isAppId(item.app)) return <AppIcon id={item.app} />;
  return <span className="dock-icon external">{item.icon ? <img src={item.icon} alt="" draggable={false} /> : <Icon name="globe" size={26} />}</span>;
}

function ShellDock() {
  const t = useT();
  const { state } = useWindowsState();
  const { changeSettings } = useAlba();
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = nav.current;
    if (!el) return;
    const report = () => {
      const r = el.getBoundingClientRect();
      toShell({ type: "dock_region", x: r.left - 4, y: r.top - 14, width: r.width + 8, height: r.height + 18 });
    };
    const observer = new ResizeObserver(report);
    observer.observe(el);
    report();
    window.addEventListener("resize", report);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", report);
    };
  }, [state]);

  // Dragging: reorders the pinned items; an open (unpinned) app dragged among them gets pinned;
  // a pinned one dragged up, out of the dock, is removed. The icon follows the mouse, the others
  // slide to make room, and the new order shows at once (before the shell confirms it).
  type Drag = { item: DockItem; pinned: boolean; x0: number; y0: number; px: number; py: number; active: boolean; out: boolean; target: number | null };
  const [drag, setDragState] = useState<Drag | null>(null);
  const [pressed, setPressed] = useState<string | null>(null);
  const [optimistic, setOptimistic] = useState<{ ids: string[]; until: number } | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const justDragged = useRef(false);
  const positions = useRef(new Map<string, number>());
  const setDrag = (d: Drag | null) => {
    dragRef.current = d;
    setDragState(d);
  };

  const allItems = [...(state?.items ?? []), ...(state?.extras ?? [])];
  const idOf = (i: DockItem) => i.pin || i.key;
  let items = state?.items ?? [];
  let extras = state?.extras ?? [];
  // A new order chosen a moment ago: it holds until the shell sends the updated list.
  if (optimistic && Date.now() < optimistic.until) {
    const byId = new Map(allItems.map((i) => [idOf(i), i]));
    items = optimistic.ids.map((id) => byId.get(id)).filter((i): i is DockItem => !!i);
    extras = allItems.filter((i) => !items.includes(i) && i.windows.length > 0);
  }
  const pinnedIds = items.map(idOf);
  useEffect(() => {
    if (optimistic && (state?.items ?? []).map(idOf).join("|") === optimistic.ids.join("|")) setOptimistic(null);
  }, [state, optimistic]);

  function targetInDock(x: number, y: number, d: Drag): number | null {
    const el = nav.current;
    if (!el) return null;
    const others = [...el.querySelectorAll<HTMLElement>("[data-pinned]")].filter((b) => b.dataset.pinned !== idOf(d.item));
    const middle = (b: HTMLElement) => el.getBoundingClientRect().left + b.offsetLeft + b.offsetWidth / 2;
    const limit = others.length ? middle(others[others.length - 1]) + 60 : el.getBoundingClientRect().left + 120;
    if (!d.pinned && x > limit) return null; // still over the open apps part
    if (y < el.getBoundingClientRect().top - 40) return null;
    return others.filter((b) => middle(b) < x).length;
  }

  function start(e: React.PointerEvent<HTMLButtonElement>, item: DockItem, pinned: boolean) {
    if (e.button !== 0) return;
    setPressed(item.key);
    if (!pinned && !item.pin) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ item, pinned, x0: e.clientX, y0: e.clientY, px: e.clientX, py: e.clientY, active: false, out: false, target: null });
  }

  function move(e: React.PointerEvent<HTMLButtonElement>) {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.x0;
    const dy = e.clientY - d.y0;
    if (!d.active && Math.hypot(dx, dy) < 6) return;
    setPressed(null);
    const out = d.pinned && dy < -50;
    setDrag({ ...d, px: e.clientX, py: e.clientY, active: true, out, target: out ? null : targetInDock(e.clientX, e.clientY, d) });
  }

  function release() {
    setPressed(null);
    const d = dragRef.current;
    setDrag(null);
    if (!d?.active) return;
    justDragged.current = true;
    window.setTimeout(() => (justDragged.current = false), 50);
    const id = idOf(d.item);
    const without = pinnedIds.filter((p) => p !== id);
    let order: string[] | null = null;
    if (d.out) order = without;
    else if (d.target !== null) order = [...without.slice(0, d.target), id, ...without.slice(d.target)];
    if (order && order.join("|") !== pinnedIds.join("|")) {
      setOptimistic({ ids: order, until: Date.now() + 4000 });
      changeSettings({ dock: order });
    }
  }

  // Preview of the new order while dragging.
  let visiblePinned = items;
  let visibleExtras = extras;
  if (drag?.active) {
    const dragged = drag.item;
    const without = items.filter((i) => i.key !== dragged.key);
    if (drag.target !== null) {
      visiblePinned = [...without.slice(0, drag.target), dragged, ...without.slice(drag.target)];
      if (!drag.pinned) visibleExtras = extras.filter((i) => i.key !== dragged.key);
    }
  }

  // Animation: the dragged icon follows the mouse; the others slide to their new place (FLIP).
  const visibleOrder = [...visiblePinned, ...visibleExtras].map((i) => i.key).join("|");
  useLayoutEffect(() => {
    const el = nav.current;
    if (!el) return;
    const next = new Map<string, number>();
    el.querySelectorAll<HTMLElement>("[data-key]").forEach((b) => {
      const key = b.dataset.key!;
      next.set(key, b.offsetLeft);
      if (drag?.active && key === drag.item.key) return;
      const before = positions.current.get(key);
      if (before !== undefined && before !== b.offsetLeft) {
        b.style.transition = "none";
        b.style.transform = `translateX(${before - b.offsetLeft}px)`;
        void b.offsetWidth;
        b.style.transition = "transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1)";
        b.style.transform = "";
      } else if (before === undefined && positions.current.size) {
        b.animate([{ transform: "scale(0.4)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 220, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
      }
    });
    positions.current = next;
  }, [visibleOrder]);

  useLayoutEffect(() => {
    const el = nav.current;
    if (!el || !drag?.active) return;
    const b = el.querySelector<HTMLElement>(`[data-key="${CSS.escape(drag.item.key)}"]`);
    if (!b) return;
    const center = el.getBoundingClientRect().left + b.offsetLeft + b.offsetWidth / 2;
    const dy = Math.max(-62, Math.min(6, drag.py - drag.y0));
    b.style.transition = "none";
    b.style.transform = `translate(${drag.px - center}px, ${dy - 10}px) scale(${drag.out ? 0.9 : 1.14})`;
  }, [drag]);

  // On release, the icon glides back to its place.
  const lastDragged = useRef<string | null>(null);
  useEffect(() => {
    if (drag?.active) {
      lastDragged.current = drag.item.key;
      return;
    }
    const key = lastDragged.current;
    lastDragged.current = null;
    const b = key ? nav.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) : null;
    if (b) {
      b.style.transition = "transform 0.24s cubic-bezier(0.2, 0.8, 0.2, 1)";
      b.style.transform = "";
    }
  }, [drag?.active]);

  function contextMenu(e: React.MouseEvent<HTMLButtonElement>, item: DockItem, pinned: boolean) {
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    toShell({ type: "dock_menu", item: { ...item, pinned }, x: r.left + r.width / 2 });
  }

  const button = (item: DockItem, pinned: boolean) => {
    const mine = drag?.active && drag.item.key === item.key;
    return (
      <button
        key={item.key}
        data-key={item.key}
        data-pinned={pinned ? idOf(item) : undefined}
        className={`${item.windows.length ? "running" : ""} ${item.active ? "is-active" : ""} ${mine ? "dragging" : ""} ${mine && drag?.out ? "leaving" : ""} ${pressed === item.key ? "pressed" : ""}`}
        data-label={mine && drag?.out ? t("dock.dropToRemove") : itemName(item)}
        onPointerDown={(e) => start(e, item, pinned)}
        onPointerMove={move}
        onPointerUp={release}
        onPointerCancel={() => (setPressed(null), setDrag(null))}
        onContextMenu={(e) => contextMenu(e, item, pinned)}
        onClick={() => !justDragged.current && toShell({ type: "item", key: item.key })}
      >
        <ItemIcon item={item} />
      </button>
    );
  };
  return (
    <nav className={`dock ${drag?.active ? "being-dragged" : ""}`} aria-label={t("dock.apps")} ref={nav}>
      <button data-label={t("dock.apps")} onClick={() => toShell({ type: "launchpad" })}>
        <AppIcon id="apps" />
      </button>
      {visiblePinned.map((i) => button(i, items.includes(i) || (drag?.target != null && i.key === drag.item.key)))}
      {visibleExtras.length > 0 && <span className="dock-divider" />}
      {visibleExtras.map((i) => button(i, false))}
      <span className="dock-divider" />
      <button data-label={t("common.trash")} onClick={() => toShell({ type: "open", app: "files", props: { start: "trash" } })}>
        <AppIcon id="trash" />
      </button>
    </nav>
  );
}

/** Right-click menu on a dock icon (shown in the overlay). */
function DockMenu({ data, close }: { data: DockMenuData; close: () => void }) {
  const t = useT();
  const { settings, changeSettings } = useAlba();
  const { item, x } = data;
  const pinned = dockItems(settings);
  const action = (label: string, icon: IconName, run: () => void, danger = false) => (
    <button
      role="menuitem"
      className={danger ? "danger" : ""}
      onClick={() => {
        close();
        run();
      }}
    >
      <Icon name={icon} size={15} /> {label}
    </button>
  );
  const width = 210;
  const left = Math.min(Math.max(8, x - width / 2), window.innerWidth - width - 8);
  return (
    <div className="dropdown-menu dock-menu" role="menu" style={{ left, width }} onPointerDown={(e) => e.stopPropagation()}>
      <span className="dock-menu-title">{itemName(item)}</span>
      {action(item.windows.length ? t("dock.show") : t("common.open"), "chevron", () => toShell({ type: "item", key: item.key }))}
      {item.pin &&
        (pinned.includes(item.pin)
          ? action(t("dock.unpin"), "pin", () => changeSettings({ dock: pinned.filter((p) => p !== item.pin) }))
          : action(t("dock.pin"), "pin", () => changeSettings({ dock: [...pinned, item.pin!] })))}
      {item.windows.length > 0 && <hr />}
      {item.windows.length > 0 &&
        action(
          t("dock.closeWindows", { count: item.windows.length }),
          "close",
          () => item.windows.forEach((id) => toShell({ type: "window", action: "close", id })),
          true,
        )}
    </div>
  );
}

function AlbaMenu({ close }: { close: () => void }) {
  const t = useT();
  const { open, lock, power, system } = useAlba();
  const item = (label: string, icon: IconName, action: () => void) => (
    <button
      role="menuitem"
      onClick={() => {
        close();
        action();
      }}
    >
      <Icon name={icon} size={16} /> {label}
    </button>
  );
  return (
    <div className="dropdown-menu shell-menu" role="menu" onPointerDown={(e) => e.stopPropagation()}>
      {item(t("menu.about"), "info", () => open("settings", { section: "about" }))}
      {item(t("menu.settings"), "settings", () => open("settings"))}
      <hr />
      {!system.live && item(t("menu.lock"), "lock", lock)}
      {!system.live && item(t("menu.logout", { name: system.full_name.split(" ")[0] }), "user", () => power("logout"))}
      {item(t("menu.restart"), "restart", () => power("restart"))}
      {item(t("menu.shutdown"), "power", () => power("shutdown"))}
    </div>
  );
}

type OverlayMode = "lock" | "panel" | "launchpad" | "switcher" | "search" | null;

function Overlay() {
  const [mode, setMode] = useState<{ mode: OverlayMode; which?: ShellPanel }>({ mode: null });
  const [apps, setApps] = useState<LaunchableApp[]>([]);
  const [switcher, setSwitcher] = useState<{ windows: SwitcherWindow[]; initial: number; nonce: number } | null>(null);
  const [nonce, setNonce] = useState(0);
  const [dockMenu, setDockMenu] = useState<DockMenuData | null>(null);
  useEffect(
    () =>
      fromShell((m) => {
        if (m.type === "mode") {
          setMode({ mode: m.mode, which: m.which });
          if (m.mode === "launchpad" || m.mode === "search") setNonce((v) => v + 1);
        } else if (m.type === "apps") setApps(m.apps || []);
        else if (m.type === "dock_menu" && m.item) setDockMenu({ item: m.item, x: Number(m.x) || 0 });
        else if (m.type === "switcher_list") setSwitcher({ windows: m.windows || [], initial: m.selected ?? 1, nonce: Date.now() });
      }),
    [],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && mode.mode === "panel" && toShell({ type: "close_overlay" });
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode]);
  const close = () => toShell({ type: "close_overlay" });
  if (mode.mode === "lock")
    return (
      <>
        <Wallpaper />
        <LockScreen onUnlock={() => toShell({ type: "unlocked" })} />
      </>
    );
  if (mode.mode === "launchpad")
    return (
      <>
        <div className="launchpad-wallpaper">
          <Wallpaper />
        </div>
        <Launchpad
          key={nonce}
          apps={apps}
          close={close}
          open={(a) => (a.kind === "alba" && a.app ? toShell({ type: "open", app: a.app }) : toShell({ type: "launch", desktop: a.desktop }))}
        />
      </>
    );
  if (mode.mode === "switcher" && switcher) return <WindowSwitcher key={switcher.nonce} windows={switcher.windows} initial={switcher.initial} />;
  if (mode.mode === "search") return <Search key={nonce} apps={apps} close={close} />;
  if (mode.mode !== "panel" || mode.which === "dialog") return null;
  if (mode.which === "dock")
    return (
      <section className="overlay-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()} onContextMenu={(e) => (e.preventDefault(), close())}>
        {dockMenu && <DockMenu data={dockMenu} close={close} />}
      </section>
    );
  return (
    <section className="overlay-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className={`overlay-panel overlay-${mode.which}`} onPointerDown={(e) => e.stopPropagation()}>
        {mode.which === "control_center" && <ControlCenter close={close} />}
        {mode.which === "sound" && <SoundPanel />}
        {mode.which === "calendar" && (
          <div className="panel-column">
            <NotificationCenter close={close} />
            <CalendarPanel />
          </div>
        )}
        {mode.which === "network" && <NetworkPanel />}
        {mode.which === "menu" && <AlbaMenu close={close} />}
      </div>
    </section>
  );
}

/** Class of an app's window content (a few apps have their own window styles). */
export function windowClass(app: AppId) {
  return app === "terminal" ? "terminal-window terminal-app-window" : app === "installer" ? "installer-window" : `window-${app}`;
}

function StandaloneApp({ app }: { app: string }) {
  const t = useT();
  const [props, setProps] = useState<Record<string, any>>(initialProps);
  const lang = language();
  useEffect(() => {
    // The window title follows the interface language (apps that name their window set it again).
    if (isAppId(app)) document.title = appName(app);
  }, [app, lang]);
  useEffect(
    () =>
      fromShell((m) => {
        if (m.type === "props") setProps((p) => ({ ...p, ...m.props, nonce: Date.now() }));
      }),
    [app],
  );
  if (!isAppId(app)) return <p className="shell-error">{t("shell.unknownApp", { app })}</p>;
  let content: React.ReactNode = null;
  switch (app) {
    case "files":
      content = <Files start={props.start} windowId={1} />;
      break;
    case "terminal":
      content = <Terminal active />;
      break;
    case "notes":
      content = <Notes path={props.path} windowId={1} />;
      break;
    case "viewer":
      content = <Viewer path={props.path} />;
      break;
    case "settings":
      content = <SettingsApp section={props.section} nonce={props.nonce} app={props.app} />;
      break;
    case "store":
      content = <Store openApp={props.app} nonce={props.nonce} />;
      break;
    case "monitor":
      content = <Monitor key={props.nonce} initialTab={props.tab} />;
      break;
    case "installer":
      content = <Installer />;
      break;
    case "music":
      content = <Music open={props.open} control={null} />;
      break;
  }
  return (
    <article className={`window app-window standalone activated ${windowClass(app)} ${APPS[app].frameless ? "frameless" : ""}`}>
      <div className="app-window-content">{content}</div>
    </article>
  );
}
