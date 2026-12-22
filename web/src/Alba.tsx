import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type Settings, type SystemInfo } from "./api";
import { daylightColors, phaseOfDay } from "./daylight";
import { screenHeight, screenWidth, setScale } from "./scale";
import { APPS, AlbaCtx, type AlbaContext, type AppId, type PowerAction, type Window, appName } from "./context";
import { errorText, setLanguage, useT } from "./i18n";
import { Settings as SettingsApp } from "./apps/Settings";
import { Files } from "./apps/Files";
import { Installer } from "./apps/Installer";
import { Store } from "./apps/Store";
import { Monitor } from "./apps/Monitor";
import { Notes, Viewer } from "./apps/Notes";
import { Music, type NowPlaying } from "./apps/Music";
import { Terminal } from "./apps/Terminal";
import { MenuBar, Dock, type PanelId } from "./components/MenuBar";
import { CalendarPanel, SoundPanel } from "./components/Panels";
import { NotificationCenter } from "./components/Notifications";
import { NetworkPanel } from "./components/NetworkPanel";
import { ControlCenter } from "./components/ControlCenter";
import { DialogBox, type DialogRequest } from "./components/Dialog";
import { Icon } from "./components/Icon";
import { AppWindow } from "./components/AppWindow";
import { LockScreen } from "./components/LockScreen";
import { Wallpaper } from "./components/Wallpaper";
import { windowClass } from "./Shell";

/**
 * The single-page desktop: Alba in a plain browser (development, tests, fallback mode), with its
 * own windows, bar and dock drawn inside the page.
 */
export function Alba() {
  const t = useT();
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState("");
  const [locked, setLocked] = useState(true);
  const [now, setNow] = useState(new Date());
  const [windows, setWindows] = useState<Window[]>([]);
  const [panel, setPanel] = useState<PanelId | null>(null);
  const [dialog, setDialog] = useState<DialogRequest | null>(null);
  const [nowPlaying, setNowPlaying] = useState<NowPlaying | null>(null);
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  const nextId = useRef(1);
  const nextZ = useRef(10);

  const applySettings = useCallback((s: Settings) => {
    setSettings(s);
    setLanguage(s.language);
  }, []);

  useEffect(() => {
    Promise.all([api.system(), api.settings()])
      .then(([s, c]) => {
        setSystem(s);
        applySettings(c.settings);
        if (s.live) setLocked(false);
      })
      .catch((e) => setError(errorText(e)));
    const timer = window.setInterval(() => setNow(new Date()), 5000);
    return () => window.clearInterval(timer);
  }, []);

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

  const focus = useCallback((id: number) => {
    setWindows((ws) => ws.map((w) => (w.id === id ? { ...w, z: ++nextZ.current, minimized: false } : w)));
  }, []);

  const open = useCallback((app: AppId, props: Record<string, any> = {}) => {
    setPanel(null);
    setWindows((ws) => {
      const spec = APPS[app];
      if (spec.single) {
        const existing = ws.find((w) => w.app === app);
        if (existing) return ws.map((w) => (w.id === existing.id ? { ...w, z: ++nextZ.current, minimized: false, props: { ...w.props, ...props } } : w));
      }
      const offset = (ws.length % 6) * 28;
      const width = Math.min(spec.width, screenWidth() - 60);
      const height = Math.min(spec.height, screenHeight() - 36 - 110);
      const created: Window = {
        id: nextId.current++,
        app,
        title: appName(app),
        x: Math.max(20, (screenWidth() - width) / 2 - 80 + offset),
        y: Math.max(12, (screenHeight() - 36 - 96 - height) / 2 + offset),
        width,
        height,
        minimized: false,
        maximized: false,
        z: ++nextZ.current,
        props,
      };
      return [...ws, created];
    });
  }, []);

  const close = useCallback((id: number) => setWindows((ws) => ws.filter((w) => w.id !== id)), []);
  const renameWindow = useCallback(
    (id: number, title: string) => setWindows((ws) => ws.map((w) => (w.id === id && w.title !== title ? { ...w, title } : w))),
    [],
  );
  const change = (id: number, changes: Partial<Window>) => setWindows((ws) => ws.map((w) => (w.id === id ? { ...w, ...changes } : w)));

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

  const lock = useCallback(() => {
    setPanel(null);
    setLocked(true);
  }, []);

  const power = useCallback(
    async (action: PowerAction) => {
      const ok = await confirm({
        title: action === "shutdown" ? t("power.confirmShutdown") : action === "logout" ? t("power.confirmLogout") : t("power.confirmRestart"),
        text: t("power.saveFirst"),
        ok: action === "shutdown" ? t("power.shutdown") : action === "logout" ? t("power.logout") : t("power.restart"),
        danger: action === "shutdown",
      });
      if (!ok) return;
      api.power(action).catch((e) => toast(errorText(e)));
    },
    [confirm, toast, t],
  );

  // Shortcut: Ctrl+Alt+L (or Super+L) locks the screen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "l" || e.key === "L") && ((e.ctrlKey && e.altKey) || e.metaKey) && system && !system.live) {
        e.preventDefault();
        lock();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lock, system]);

  useEffect(() => {
    if (settings) setScale(settings.scale ?? 1.25);
  }, [settings?.scale]);

  // Check for an update a little after logging in; if there is one, say so once.
  useEffect(() => {
    if (!system || system.live || locked) return;
    const timer = setTimeout(() => {
      api
        .checkUpdate()
        .then((i) => i.available && toast(t("update.availableToast")))
        .catch(() => {});
    }, 15000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [system, locked]);

  // In the installation session, the installer opens by itself.
  const openedInstaller = useRef(false);
  useEffect(() => {
    if (system?.live && !openedInstaller.current) {
      openedInstaller.current = true;
      open("installer");
    }
  }, [system, open]);

  const ctx: AlbaContext | null = useMemo(
    () =>
      system && settings
        ? { system, settings, now, changeSettings, open, close, renameWindow, toast, confirm, prompt, lock, power, nowPlaying, setNowPlaying }
        : null,
    [system, settings, now, changeSettings, open, close, renameWindow, toast, confirm, prompt, lock, power, nowPlaying],
  );

  if (error)
    return (
      <main className="desktop">
        <Wallpaper />
        <div className="startup-failure">
          <Icon name="logo" size={48} />
          <h1>{t("startup.failed")}</h1>
          <p>{error}</p>
          <button onClick={() => location.reload()}>{t("common.retry")}</button>
        </div>
      </main>
    );
  if (!ctx || !settings || !system)
    return (
      <main className="desktop loading">
        <Wallpaper />
      </main>
    );

  const visible = windows.filter((w) => !w.minimized);
  const active = visible.reduce<Window | null>((a, w) => (!a || w.z > a.z ? w : a), null);

  function dockClick(app: AppId | "trash") {
    if (app === "trash") return open("files", { start: "trash" });
    const mine = windows.filter((w) => w.app === app);
    if (!mine.length) return open(app);
    const top = mine.reduce((a, w) => (w.z > a.z ? w : a));
    if (active?.id === top.id && !top.minimized) change(top.id, { minimized: true });
    else focus(top.id);
  }

  function content(w: Window) {
    switch (w.app) {
      case "files":
        return <Files start={w.props.start} windowId={w.id} />;
      case "terminal":
        return <Terminal active={active?.id === w.id} />;
      case "notes":
        return <Notes path={w.props.path} windowId={w.id} />;
      case "viewer":
        return <Viewer path={w.props.path} />;
      case "settings":
        return <SettingsApp section={w.props.section} />;
      case "installer":
        return <Installer />;
      case "store":
        return <Store />;
      case "monitor":
        return <Monitor />;
      case "music":
        return (
          <Music
            open={w.props.open}
            control={{
              window: w,
              focus: () => focus(w.id),
              move: (x, y) => change(w.id, { x, y }),
              resize: (x, y, width, height) => change(w.id, { x, y, width, height, maximized: false }),
              minimize: () => change(w.id, { minimized: true }),
              maximize: () => change(w.id, { maximized: !w.maximized }),
              close: () => close(w.id),
            }}
          />
        );
    }
  }

  return (
    <AlbaCtx.Provider value={ctx}>
      <main
        className={`desktop ${settings.theme === "dark" ? "dark" : ""} ${system.live ? "install-mode" : ""}`}
        style={daylightColors(settings, now)}
        data-phase={phaseOfDay(now)}
      >
        <Wallpaper />
        {locked ? (
          <LockScreen onUnlock={() => setLocked(false)} />
        ) : (
          <>
            <MenuBar activeName={active ? appName(active.app) : "Alba"} panel={panel} onPanel={(which) => setPanel(panel === which ? null : which)} />
            <section className="workspace" aria-label={t("desktop.title")} onPointerDown={(e) => e.target === e.currentTarget && setPanel(null)}>
              {windows.map((w) => (
                <AppWindow
                  key={w.id}
                  window={w}
                  active={active?.id === w.id}
                  className={windowClass(w.app)}
                  frameless={APPS[w.app].frameless}
                  onFocus={() => active?.id !== w.id && focus(w.id)}
                  onClose={() => close(w.id)}
                  onMinimize={() => change(w.id, { minimized: true })}
                  onMaximize={() => change(w.id, { maximized: !w.maximized })}
                  onMove={(x, y) => change(w.id, { x, y })}
                  onResize={(width, height) => change(w.id, { width, height })}
                >
                  {content(w)}
                </AppWindow>
              ))}
              {panel === "control_center" && <ControlCenter close={() => setPanel(null)} />}
              {panel === "sound" && <SoundPanel />}
              {panel === "calendar" && (
                <div className="panel-column">
                  <NotificationCenter close={() => setPanel(null)} />
                  <CalendarPanel />
                </div>
              )}
              {panel === "network" && <NetworkPanel />}
            </section>
            <Dock windows={windows} onClick={dockClick} live={system.live} />
          </>
        )}
        <div className="toasts" aria-live="polite">
          {toasts.map((a) => (
            <div key={a.id} className="toast">
              {a.text}
            </div>
          ))}
        </div>
        {dialog && <DialogBox d={dialog} close={() => setDialog(null)} />}
      </main>
    </AlbaCtx.Provider>
  );
}
