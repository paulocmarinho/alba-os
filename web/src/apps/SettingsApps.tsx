import { useEffect, useMemo, useState } from "react";
import { AppIcon } from "../components/AppArt";
import { type AllUpdates, api, apps as appsApi, type AutostartApp, type DefaultApp, type DefaultAppCategory, type InstalledApp, monitor, type StoreTask, type UpdatePart } from "../api";
import { Switch } from "../components/ControlCenter";
import { Icon } from "../components/Icon";
import { appName, isAppId, useAlba } from "../context";
import { onEvent, toShell } from "../bridge";
import { errorText, formatSize, tMaybe, useT } from "../i18n";

function InstalledIcon({ icon, name, albaApp }: { icon?: string; name: string; albaApp?: string }) {
  const [failed, setFailed] = useState(false);
  if (isAppId(albaApp)) return <AppIcon id={albaApp} className="apps-icon" />;
  if (icon && !failed) return <img className="apps-icon" src={monitor.iconUrl(icon)} alt="" onError={() => setFailed(true)} draggable={false} />;
  return <span className="apps-icon empty">{name.slice(0, 1).toUpperCase()}</span>;
}

/** Settings › Apps: what is installed, uninstalling, default apps and what opens at login. */
export function SettingsApps({ initialQuery }: { initialQuery?: string }) {
  const t = useT();
  const { confirm, prompt, toast } = useAlba();
  const [apps, setApps] = useState<InstalledApp[] | null>(null);
  const [tasks, setTasks] = useState<Record<string, StoreTask>>({});
  const [removing, setRemoving] = useState<string | null>(null);
  const [query, setQuery] = useState(initialQuery || "");
  const [defaults, setDefaults] = useState<Record<DefaultAppCategory, DefaultApp> | null>(null);
  const [autostart, setAutostart] = useState<AutostartApp[] | null>(null);
  const [showAllAutostart, setShowAllAutostart] = useState(false);

  const load = () =>
    appsApi
      .list()
      .then((r) => {
        setApps(r.apps);
        setTasks(r.tasks);
      })
      .catch((e) => toast(errorText(e)));

  useEffect(() => {
    load();
    appsApi.defaults().then(setDefaults).catch(() => {});
    appsApi.autostart().then((r) => setAutostart(r.apps)).catch(() => {});
    return onEvent((m) => {
      if (m.type === "store" && m.tasks) setTasks(m.tasks);
      if (m.type === "apps_changed") load();
    });
  }, []);
  useEffect(() => {
    if (initialQuery) setQuery(initialQuery);
  }, [initialQuery]);

  const visible = useMemo(() => (apps || []).filter((a) => !query || a.name.toLowerCase().includes(query.toLowerCase())), [apps, query]);
  const total = (apps || []).reduce((s, a) => s + (a.size || 0), 0);

  async function uninstall(a: InstalledApp) {
    let password: string | undefined;
    if (a.source === "system") {
      const p = await prompt({ title: t("settingsApps.uninstallTitle", { name: a.name }), text: t("settingsApps.uninstallSystemText"), ok: t("settingsApps.uninstall"), password: true, danger: true });
      if (!p) return;
      password = p;
    } else {
      const ok = await confirm({ title: t("settingsApps.uninstallTitle", { name: a.name }), text: t("settingsApps.uninstallStoreText"), ok: t("settingsApps.uninstall"), danger: true });
      if (!ok) return;
    }
    setRemoving(a.id);
    try {
      await appsApi.uninstall(a, password);
      if (a.source === "system") {
        toast(t("settingsApps.uninstalled", { name: a.name }));
        load();
      }
    } catch (e) {
      toast(errorText(e));
    } finally {
      setRemoving(null);
    }
  }

  const autostartName = (a: AutostartApp) => (a.alba_app ? appName(a.alba_app) : a.name || a.id);

  return (
    <>
      <h2>{t("settings.apps")}</h2>
      <div className="apps-header">
        <label className="apps-search">
          <Icon name="search" size={14} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("settingsApps.search")} aria-label={t("settingsApps.search")} />
        </label>
        <button className="button-secondary" onClick={() => toShell({ type: "open", app: "store" })}>
          <Icon name="store" size={14} /> Alba Store
        </button>
      </div>

      <div className="setting-group apps-list">
        {apps === null && <p className="apps-empty">{t("settingsApps.looking")}</p>}
        {apps && visible.length === 0 && <p className="apps-empty">{query ? t("monitor.noMatch") : t("settingsApps.none")}</p>}
        {visible.map((a) => {
          const task = tasks[a.package || ""];
          const busy = removing === a.id || (task && task.state === "running");
          return (
            <div key={a.id} className="apps-row">
              <InstalledIcon icon={a.icon} name={a.name} />
              <span className="apps-text">
                <strong>{a.name}</strong>
                <small>
                  {[a.source === "store" ? "Alba Store" : t("settingsApps.system"), a.version && t("settingsApps.version", { version: a.version }), a.size ? formatSize(a.size) : ""]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </span>
              <button className="button-secondary small" onClick={() => toShell({ type: "launch", desktop: a.desktop })}>
                {t("common.open")}
              </button>
              {a.protected ? (
                <span className="apps-protected" title={t(`settingsApps.protected.${a.protected_reason || "part_of_alba"}`)}>
                  <Icon name="lock" size={12} /> {t(`settingsApps.protectedShort.${a.protected_reason || "part_of_alba"}`)}
                </span>
              ) : (
                <button className="button-danger small" disabled={!!busy} onClick={() => uninstall(a)}>
                  {busy ? (task && task.progress ? `${task.progress}%` : t("store.step.removing")) : t("settingsApps.uninstall")}
                </button>
              )}
            </div>
          );
        })}
        {apps && apps.length > 0 && <p className="apps-footer">{t("settingsApps.total", { count: apps.length, size: formatSize(total) })}</p>}
      </div>

      <h3>{t("settingsApps.defaults")}</h3>
      <div className="setting-group">
        {!defaults && <p className="apps-empty">{t("common.loading")}</p>}
        {defaults &&
          (Object.entries(defaults) as [DefaultAppCategory, DefaultApp][]).map(([category, d]) => (
            <div className="setting-row" key={category}>
              <span>{t(`settingsApps.category.${category}`)}</span>
              {d.options.length ? (
                <select
                  className="apps-select"
                  value={d.current || ""}
                  onChange={(e) =>
                    appsApi
                      .setDefault(category, e.target.value)
                      .then(setDefaults)
                      .catch((er) => toast(errorText(er)))
                  }
                >
                  {d.options.map((o) => (
                    <option key={o.desktop} value={o.desktop}>
                      {o.name}
                    </option>
                  ))}
                </select>
              ) : (
                <small className="subtle">{t("settingsApps.noAppOpensThis")}</small>
              )}
            </div>
          ))}
      </div>

      <h3>{t("settingsApps.openAtLogin")}</h3>
      <div className="setting-group">
        {autostart && autostart.filter((a) => a.enabled).length === 0 && !showAllAutostart && <p className="apps-empty">{t("settingsApps.noneAtLogin")}</p>}
        {autostart
          ?.filter((a) => showAllAutostart || a.enabled)
          .map((a) => (
            <div className="setting-row" key={a.id}>
              <span className="apps-autostart">
                <InstalledIcon icon={a.icon} name={autostartName(a)} albaApp={a.alba_app} /> {autostartName(a)}
              </span>
              <Switch
                on={a.enabled}
                label={t("settingsApps.openNameAtLogin", { name: autostartName(a) })}
                onChange={() =>
                  appsApi
                    .setAutostart(a.id, !a.enabled)
                    .then((r) => setAutostart(r.apps))
                    .catch((e) => toast(errorText(e)))
                }
              />
            </div>
          ))}
        <button className="apps-more" onClick={() => setShowAllAutostart((v) => !v)}>
          {showAllAutostart ? t("settingsApps.showEnabledOnly") : t("settingsApps.chooseApps")}
        </button>
      </div>
    </>
  );
}

type Progress = { part: string; step: string | null; package: string | null; index: number; total: number; progress: number | null };

/** Updates: Alba, the system (Linux) and store apps, in one button. */
export function UpdateEverything() {
  const t = useT();
  const { confirm, toast, power } = useAlba();
  const [info, setInfo] = useState<AllUpdates | null>(null);
  const [state, setState] = useState<"checking" | "ready" | "updating" | "error">("checking");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<Progress | null>(null);
  const [rebootNeeded, setRebootNeeded] = useState(false);

  async function check(force = false) {
    setState("checking");
    setError("");
    try {
      const r = await appsApi.updates(force);
      setInfo(r);
      setRebootNeeded(!!r.reboot_required);
      setState("ready");
    } catch (e) {
      setError(errorText(e));
      setState("error");
    }
  }

  useEffect(() => {
    check();
    return onEvent((m) => {
      if (m.type === "update_progress") setProgress({ part: m.part, step: m.step, package: m.package, index: m.index, total: m.total, progress: m.progress });
    });
  }, []);

  const alba = !!info?.alba.available;
  const system = info?.system?.pending ?? 0;
  const fromStore = info?.store?.pending ?? 0;
  const anything = alba || system > 0 || fromStore > 0;

  async function update() {
    const parts: UpdatePart[] = [];
    if (alba) parts.push("alba");
    if (system > 0) parts.push("system");
    if (fromStore > 0) parts.push("store");
    const ok = await confirm({ title: t("update.confirmTitle"), text: system > 30 ? t("update.confirmManyText") : t("update.confirmText"), ok: t("update.update") });
    if (!ok) return;
    setState("updating");
    setProgress({ part: parts[0], step: "start", package: null, index: 0, total: 0, progress: null });
    try {
      const r = await appsApi.update(parts);
      setRebootNeeded(r.reboot);
      if (r.alba) {
        toast(t("update.doneReloading"));
        await api.reload(true);
      } else {
        toast(t("update.done"));
        check(true);
      }
    } catch (e) {
      setError(errorText(e));
      setState("error");
    }
  }

  const progressText = (p: Progress | null) => {
    if (!p) return t("store.step.updating");
    const part = tMaybe(`update.part.${p.part}`) || "";
    const step =
      p.step === "package" && p.package
        ? t("update.step.package", { name: p.package, index: p.index, total: p.total })
        : (p.step && tMaybe(`update.step.${p.step}`)) || t("store.step.updating");
    return part ? `${part}: ${step}` : step;
  };

  const current = info?.alba.current;
  const row = (label: string, text: string, pending: boolean) => (
    <div className="update-row">
      <span className={`update-dot ${pending ? "pending" : ""}`} />
      <span>
        <strong>{label}</strong>
        <small>{text}</small>
      </span>
    </div>
  );

  const systemText = () => {
    if (!info?.system) return "";
    if (info.system.error) return errorText({ code: info.system.error });
    if (info.system.pending === null) return t("update.couldNotCheck");
    if (!system) return t("update.upToDateShort");
    return info.system.kernel ? t("update.systemPendingKernel", { count: system }) : t("update.systemPending", { count: system });
  };

  return (
    <div className="setting-group updates">
      <div className="setting-row">
        <span className="update-text">
          <strong>{t("update.title")}</strong>
          <small>
            {state === "checking"
              ? t("update.checking")
              : state === "updating"
                ? progressText(progress)
                : state === "error"
                  ? error
                  : anything
                    ? t("update.available")
                    : t("update.upToDate")}
          </small>
        </span>
        {state === "updating" ? (
          <span className="store-progress large">
            <span style={{ width: `${Math.max(6, (progress?.progress ?? 0.08) * 100)}%` }} />
            <em>{progress?.progress ? `${Math.round(progress.progress * 100)}%` : "…"}</em>
          </span>
        ) : anything && state === "ready" ? (
          <button className="button-accent" onClick={update}>
            {t("update.updateAll")}
          </button>
        ) : (
          <button className="button-secondary" onClick={() => check(true)} disabled={state === "checking"}>
            {t("update.check")}
          </button>
        )}
      </div>
      {info && state !== "checking" && (
        <div className="update-details">
          {row(
            "Alba OS",
            alba && info.alba.latest
              ? t("update.albaNew", { version: info.alba.latest.version })
              : info.alba.error
                ? errorText({ code: info.alba.error })
                : t("update.albaInstalled", { version: current?.version || "", commit: current?.commit ? ` (${current.commit.slice(0, 7)})` : "" }),
            alba,
          )}
          {info.system && row(t("update.part.system"), systemText(), system > 0)}
          {info.store && row(t("update.part.store"), fromStore ? t("update.storePending", { count: fromStore }) : t("update.upToDateShort"), fromStore > 0)}
        </div>
      )}
      {rebootNeeded && (
        <div className="update-restart">
          <Icon name="restart" size={16} />
          <span>{t("update.kernelUpdated")}</span>
          <button className="button-accent small" onClick={() => power("restart")}>
            {t("power.restart")}
          </button>
        </div>
      )}
    </div>
  );
}
