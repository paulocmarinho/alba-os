import { useEffect, useMemo, useRef, useState } from "react";
import { AppIcon } from "../components/AppArt";
import { type MonitorApp, type MonitorSample, monitor } from "../api";
import { Icon } from "../components/Icon";
import { appName, isAppId, useAlba } from "../context";
import { compareText, errorText, formatNumber, formatSize, tMaybe, useT } from "../i18n";

const HISTORY = 60; // points in the charts (1.5 s each: a minute and a half)
const INTERVAL = 1500;

type SortBy = "name" | "cpu" | "memory";
export type MonitorTab = "apps" | "performance";

const speed = (b: number) => (b < 1024 ? `${Math.round(b)} B/s` : `${formatSize(b)}/s`);
const pct = (v: number) => `${formatNumber(v, { maximumFractionDigits: v < 10 ? 1 : 0 })}%`;

/** Display name of a monitor entry: Alba's apps and system parts are named in the interface's language. */
export function monitorName(a: MonitorApp) {
  if (a.alba_app) return appName(a.alba_app);
  if (a.component) return tMaybe(`monitor.component.${a.component}`) || a.component;
  return a.name || String(a.pid);
}

const entryKey = (a: MonitorApp) => a.alba_app || a.component || a.name || String(a.pid);

function ProcessIcon({ app }: { app: MonitorApp }) {
  const [failed, setFailed] = useState(false);
  if (isAppId(app.alba_app)) return <AppIcon id={app.alba_app} className="mon-icon" />;
  if (app.icon && !failed) return <img className="mon-icon" src={monitor.iconUrl(app.icon)} alt="" onError={() => setFailed(true)} draggable={false} />;
  return (
    <span className={`mon-icon empty ${app.protected ? "system" : ""}`}>
      {app.protected ? <Icon name="settings" size={13} /> : monitorName(app).slice(0, 1).toUpperCase()}
    </span>
  );
}

/** Area chart (one or two series) that scrolls to the left. */
function Chart({ series, max, colors }: { series: number[][]; max?: number; colors: string[] }) {
  const top = max ?? Math.max(1, ...series.flat()) * 1.15;
  const path = (s: number[]) => {
    const points = s.map((v, i) => `${((i + HISTORY - s.length) / (HISTORY - 1)) * 100},${40 - (Math.min(v, top) / top) * 38}`);
    return points.length ? `M${points.join(" L")}` : "";
  };
  return (
    <svg className="mon-chart" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
      {[10, 20, 30].map((y) => (
        <line key={y} x1="0" x2="100" y1={y} y2={y} className="grid" />
      ))}
      {series.map((s, i) => {
        const d = path(s);
        if (!d) return null;
        const start = ((HISTORY - s.length) / (HISTORY - 1)) * 100;
        return (
          <g key={i} style={{ color: colors[i] }}>
            {i === 0 && <path d={`${d} L100,40 L${start},40 Z`} className="area" />}
            <path d={d} className={`line ${i > 0 ? "second" : ""}`} vectorEffect="non-scaling-stroke" />
          </g>
        );
      })}
    </svg>
  );
}

/** Activity Monitor: what is using the processor, memory, disk and network. */
export function Monitor({ initialTab }: { initialTab?: MonitorTab } = {}) {
  const t = useT();
  const { confirm, toast } = useAlba();
  const [tab, setTab] = useState<MonitorTab>(initialTab || "apps");
  const [sample, setSample] = useState<MonitorSample | null>(null);
  const [history, setHistory] = useState({ cpu: [] as number[], memory: [] as number[], read: [] as number[], write: [] as number[], rx: [] as number[], tx: [] as number[] });
  const [sort, setSort] = useState<{ by: SortBy; desc: boolean }>({ by: "cpu", desc: true });
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [showSystem, setShowSystem] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    const read = () =>
      monitor
        .sample()
        .then((s) => {
          if (!alive.current) return;
          setSample(s);
          const push = (list: number[], v: number) => [...list, v].slice(-HISTORY);
          setHistory((h) => ({
            cpu: push(h.cpu, s.cpu.total),
            memory: push(h.memory, (s.memory.used / Math.max(1, s.memory.total)) * 100),
            read: push(h.read, s.disk.read),
            write: push(h.write, s.disk.write),
            rx: push(h.rx, s.network.received),
            tx: push(h.tx, s.network.sent),
          }));
        })
        .catch(() => {});
    read();
    const timer = window.setInterval(read, INTERVAL);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
    };
  }, []);

  const sorted = (list: MonitorApp[]) =>
    [...list]
      .filter((a) => !query || monitorName(a).toLowerCase().includes(query.toLowerCase()))
      .sort((a, b) => {
        const v = sort.by === "name" ? compareText(monitorName(a), monitorName(b)) : a[sort.by] - b[sort.by];
        return sort.desc ? -v : v;
      });
  const apps = useMemo(() => (sample ? sorted(sample.apps) : []), [sample, sort, query]);
  const system = useMemo(() => (sample ? sorted(sample.system) : []), [sample, sort, query]);
  const chosen = sample?.apps.find((a) => entryKey(a) === selected) || null;

  const end = async () => {
    if (!chosen) return;
    const name = monitorName(chosen);
    const ok = await confirm({ title: t("monitor.endTitle", { name }), text: t("monitor.endText"), ok: t("monitor.end"), danger: true });
    if (!ok) return;
    const pids = chosen.pids?.length ? chosen.pids : [chosen.pid];
    await monitor.end(pids).catch((e) => toast(errorText(e)));
    // If it's still open after a few seconds, offer to force it.
    window.setTimeout(async () => {
      const s = await monitor.sample().catch(() => null);
      const still = s?.apps.find((x) => pids.includes(x.pid));
      if (!still) return;
      const force = await confirm({ title: t("monitor.notResponding", { name }), text: t("monitor.forceText"), ok: t("monitor.forceQuit"), danger: true });
      if (force) monitor.end(pids, true).catch((e) => toast(errorText(e)));
    }, 3000);
  };

  const header = (by: SortBy, label: string, className = "") => (
    <button className={`mon-col ${className} ${sort.by === by ? "activated" : ""}`} onClick={() => setSort((s) => ({ by, desc: s.by === by ? !s.desc : by !== "name" }))}>
      {label}
      {sort.by === by && <span className="mon-arrow">{sort.desc ? "▾" : "▴"}</span>}
    </button>
  );

  const row = (a: MonitorApp) => (
    <div
      key={entryKey(a)}
      className={`mon-row ${selected === entryKey(a) ? "is-selected" : ""} ${a.protected ? "protected" : ""}`}
      onClick={() => !a.protected && setSelected(entryKey(a))}
      role="row"
    >
      <span className="mon-name">
        <ProcessIcon app={a} />
        <span>
          {monitorName(a)}
          {a.processes > 1 && <small>{t("monitor.processes", { count: a.processes })}</small>}
        </span>
      </span>
      <span className={`mon-num ${a.cpu >= 50 ? "high" : ""}`}>{pct(a.cpu)}</span>
      <span className="mon-num">{formatSize(a.memory)}</span>
    </div>
  );

  const memory = sample?.memory;
  return (
    <div className="monitor">
      <header className="mon-top">
        <div className="mon-tabs" role="tablist">
          <button role="tab" aria-selected={tab === "apps"} className={tab === "apps" ? "activated" : ""} onClick={() => setTab("apps")}>
            {t("monitor.apps")}
          </button>
          <button role="tab" aria-selected={tab === "performance"} className={tab === "performance" ? "activated" : ""} onClick={() => setTab("performance")}>
            {t("monitor.performance")}
          </button>
        </div>
        {tab === "apps" && (
          <>
            <label className="mon-search">
              <Icon name="search" size={14} />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("common.search")} aria-label={t("monitor.searchApp")} />
            </label>
            <button className="mon-end" disabled={!chosen} onClick={end} title={t("monitor.endSelected")}>
              <Icon name="close" size={14} /> {t("monitor.end")}
            </button>
          </>
        )}
      </header>

      {!sample && <p className="mon-loading">{t("monitor.measuring")}</p>}

      {sample && tab === "apps" && (
        <div className="mon-table" role="table">
          <div className="mon-header" role="row">
            {header("name", t("common.name"), "mon-name")}
            {header("cpu", t("monitor.cpu"), "mon-num")}
            {header("memory", t("monitor.memory"), "mon-num")}
          </div>
          <div className="mon-body">
            {apps.map(row)}
            {apps.length === 0 && <p className="mon-empty">{query ? t("monitor.noMatch") : t("monitor.noApps")}</p>}
            <button className="mon-group" onClick={() => setShowSystem((v) => !v)}>
              <span className={`mon-triangle ${showSystem ? "open" : ""}`}>▸</span> {t("monitor.systemProcesses")}
              <small>
                {system.length} · {pct(system.reduce((s, a) => s + a.cpu, 0))} · {formatSize(system.reduce((s, a) => s + a.memory, 0))}
              </small>
            </button>
            {showSystem && system.map(row)}
          </div>
        </div>
      )}

      {sample && tab === "performance" && memory && (
        <div className="mon-cards">
          <section className="mon-card">
            <div className="mon-card-top">
              <span>{t("monitor.cpu")}</span>
              <strong>{pct(sample.cpu.total)}</strong>
            </div>
            <Chart series={[history.cpu]} max={100} colors={["var(--accent, #e0662f)"]} />
            <div className="mon-cores">
              {sample.cpu.cores.map((n, i) => (
                <span key={i} title={t("monitor.core", { n: i + 1, value: pct(n) })}>
                  <i style={{ height: `${Math.max(3, n)}%` }} />
                </span>
              ))}
            </div>
            <small>{t("monitor.coresLoad", { count: sample.cpu.cores.length, load: formatNumber(sample.cpu.load[0]) })}</small>
          </section>
          <section className="mon-card">
            <div className="mon-card-top">
              <span>{t("monitor.memory")}</span>
              <strong>
                {formatSize(memory.used)} <em>{t("monitor.ofTotal", { total: formatSize(memory.total) })}</em>
              </strong>
            </div>
            <Chart series={[history.memory]} max={100} colors={["#5c9ff0"]} />
            <div className="mon-bar">
              <span className="used" style={{ width: `${(memory.used / memory.total) * 100}%` }} />
              <span className="cache" style={{ width: `${(Math.min(memory.cache, memory.total - memory.used) / memory.total) * 100}%` }} />
            </div>
            <small>
              {t("monitor.cached", { size: formatSize(memory.cache) })}
              {memory.swap_total > 0 && ` · ${t("monitor.swap", { used: formatSize(memory.swap_used), total: formatSize(memory.swap_total) })}`}
            </small>
          </section>
          <section className="mon-card">
            <div className="mon-card-top">
              <span>{t("monitor.disk")}</span>
              <strong>{speed(sample.disk.read + sample.disk.write)}</strong>
            </div>
            <Chart series={[history.read, history.write]} colors={["#9b78de", "#e483b6"]} />
            <small className="mon-legend">
              <i style={{ background: "#9b78de" }} /> {t("monitor.reading", { speed: speed(sample.disk.read) })} <i style={{ background: "#e483b6" }} />{" "}
              {t("monitor.writing", { speed: speed(sample.disk.write) })}
            </small>
          </section>
          <section className="mon-card">
            <div className="mon-card-top">
              <span>{t("bar.network")}</span>
              <strong>{speed(sample.network.received + sample.network.sent)}</strong>
            </div>
            <Chart series={[history.rx, history.tx]} colors={["#3fb7cb", "#ef9a55"]} />
            <small className="mon-legend">
              <i style={{ background: "#3fb7cb" }} /> {t("monitor.receiving", { speed: speed(sample.network.received) })} <i style={{ background: "#ef9a55" }} />{" "}
              {t("monitor.sending", { speed: speed(sample.network.sent) })}
            </small>
          </section>
        </div>
      )}

      {sample && (
        <footer className="mon-footer">
          <span>
            {t("monitor.cpu")} {pct(sample.cpu.total)}
          </span>
          <span>
            {t("monitor.memory")} {formatSize(sample.memory.used)} {t("monitor.ofTotal", { total: formatSize(sample.memory.total) })}
          </span>
          <span>
            {t("monitor.appCount", { count: sample.apps.length })} · {t("monitor.processes", { count: sample.process_count })}
          </span>
        </footer>
      )}
    </div>
  );
}

