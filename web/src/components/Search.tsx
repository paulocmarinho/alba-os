import { useEffect, useMemo, useRef, useState } from "react";
import { type FoundFile, files } from "../api";
import { useAlba } from "../context";
import { toShell } from "../bridge";
import { formatNumber, type MessageKey, useT } from "../i18n";
import { Icon, type IconName } from "./Icon";
import { type LaunchableApp, LaunchableIcon, launchableName, withoutAccents } from "./Launchpad";

/** The search calculator: + − × ÷ ^ %, parentheses, decimal comma or point. No eval. */
export function calculate(text: string): number | null {
  const s = text.replace(/\s+/g, "").replace(/,/g, ".").replace(/[x×]/gi, "*").replace(/÷/g, "/").replace(/−/g, "-");
  if (!/^[\d.+\-*/^%()]+$/.test(s) || !/[\d]/.test(s) || !/[+\-*/^%]/.test(s.replace(/^-/, ""))) return null;
  let i = 0;
  const number = (): number => {
    if (s[i] === "(") {
      i++;
      const v = sum();
      if (s[i] !== ")") throw 0;
      i++;
      return v;
    }
    if (s[i] === "-") {
      i++;
      return -number();
    }
    const m = /^\d*\.?\d+/.exec(s.slice(i));
    if (!m) throw 0;
    i += m[0].length;
    let v = parseFloat(m[0]);
    if (s[i] === "%") {
      i++;
      v /= 100;
    }
    return v;
  };
  const power = (): number => {
    const base = number();
    if (s[i] === "^") {
      i++;
      return Math.pow(base, power());
    }
    return base;
  };
  const product = (): number => {
    let v = power();
    while (s[i] === "*" || s[i] === "/") {
      const op = s[i++];
      const d = power();
      v = op === "*" ? v * d : v / d;
    }
    return v;
  };
  const sum = (): number => {
    let v = product();
    while (s[i] === "+" || s[i] === "-") {
      const op = s[i++];
      const d = product();
      v = op === "+" ? v + d : v - d;
    }
    return v;
  };
  try {
    const v = sum();
    return i === s.length && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

type Result = {
  key: string;
  group: string;
  title: string;
  subtitle?: string;
  icon: React.ReactNode;
  run: () => void;
};

/** Settings sections that search can open (names and keywords come from the catalogue). */
const SETTINGS_SECTIONS: { section: string; name: MessageKey; keywords: MessageKey; icon: IconName }[] = [
  { section: "appearance", name: "settings.appearance", keywords: "search.keywords.appearance", icon: "palette" },
  { section: "network", name: "settings.network", keywords: "search.keywords.network", icon: "wifi" },
  { section: "sound", name: "settings.sound", keywords: "search.keywords.sound", icon: "volume" },
  { section: "language", name: "settings.language", keywords: "search.keywords.language", icon: "keyboard" },
  { section: "about", name: "menu.about", keywords: "search.keywords.about", icon: "info" },
];

export function fileIcon(f: { name: string; folder?: boolean }): IconName {
  if (f.folder) return "folder";
  const ext = f.name.split(".").pop()?.toLowerCase() || "";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"].includes(ext)) return "image";
  if (["mp3", "flac", "ogg", "wav", "m4a", "opus"].includes(ext)) return "music";
  if (["mp4", "mkv", "webm", "mov", "avi"].includes(ext)) return "video";
  if (["zip", "tar", "gz", "xz", "7z", "rar", "zst"].includes(ext)) return "archive";
  if (["txt", "md", "json", "csv", "log", "conf", "ini", "py", "js", "ts", "sh", "html", "css"].includes(ext)) return "note";
  return "file";
}

/** Global search (Super+Space): apps, settings, files and calculations. */
export function Search({ apps, close }: { apps: LaunchableApp[]; close: () => void }) {
  const t = useT();
  const { open, lock, power, settings, changeSettings } = useAlba();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [found, setFound] = useState<FoundFile[]>([]);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => field.current?.focus(), []);

  useEffect(() => {
    setSelected(0);
    if (query.trim().length < 2) return setFound([]);
    const timer = window.setTimeout(() => {
      files
        .search(query.trim())
        .then((r) => setFound(r.files))
        .catch(() => setFound([]));
    }, 160);
    return () => window.clearTimeout(timer);
  }, [query]);

  const openApp = (a: LaunchableApp) =>
    a.kind === "alba" && a.app ? toShell({ type: "open", app: a.app }) : toShell({ type: "launch", desktop: a.desktop });

  const openFile = (f: FoundFile) => {
    const icon = fileIcon(f);
    if (f.folder) open("files", { start: f.path });
    else if (icon === "image") open("viewer", { path: f.path });
    else if (icon === "music") open("music", { open: { paths: [f.path], nonce: Date.now() } });
    else if (icon === "note") open("notes", { path: f.path });
    else files.open(f.path).catch(() => open("files", { start: f.path.split("/").slice(0, -1).join("/") }));
  };

  const results = useMemo(() => {
    const term = withoutAccents(query.trim());
    if (!term) return [] as Result[];
    const r: Result[] = [];
    const total = calculate(query);
    if (total !== null) {
      r.push({
        key: "calc",
        group: t("search.calculator"),
        title: `= ${formatNumber(total, { maximumFractionDigits: 10 })}`,
        subtitle: t("search.copyResult"),
        icon: (
          <span className="search-icon calc">
            <Icon name="calc" size={20} />
          </span>
        ),
        run: () => navigator.clipboard?.writeText(String(total)).catch(() => {}),
      });
    }
    const score = (name: string, extra = "") => {
      const n = withoutAccents(name);
      if (n.startsWith(term)) return 0;
      if (n.split(/[\s.\-_]/).some((p) => p.startsWith(term))) return 1;
      if (n.includes(term)) return 2;
      if (withoutAccents(extra).includes(term)) return 3;
      return -1;
    };
    apps
      .map((a) => ({ a, n: score(launchableName(a), a.keywords) }))
      .filter((x) => x.n >= 0)
      .sort((x, y) => x.n - y.n)
      .slice(0, 6)
      .forEach(({ a }) =>
        r.push({ key: `app-${a.key}`, group: t("search.apps"), title: launchableName(a), icon: <LaunchableIcon app={a} small />, run: () => openApp(a) }),
      );
    SETTINGS_SECTIONS.filter((s) => score(t(s.name), t(s.keywords)) >= 0).forEach((s) =>
      r.push({
        key: `settings-${s.section}`,
        group: t("app.settings"),
        title: t(s.name),
        subtitle: t("search.systemSettings"),
        icon: (
          <span className="search-icon">
            <Icon name={s.icon} size={18} />
          </span>
        ),
        run: () => open("settings", { section: s.section }),
      }),
    );
    const dark = settings.theme === "dark";
    const actions: { name: string; keywords: string; icon: IconName; run: () => void }[] = [
      { name: t("menu.lock"), keywords: t("search.keywords.lock"), icon: "lock", run: lock },
      { name: t("power.restart"), keywords: t("search.keywords.restart"), icon: "restart", run: () => power("restart") },
      { name: t("power.shutdown"), keywords: t("search.keywords.shutdown"), icon: "power", run: () => power("shutdown") },
      {
        name: dark ? t("search.useLightMode") : t("search.useDarkMode"),
        keywords: t("search.keywords.theme"),
        icon: "moon",
        run: () => changeSettings({ theme: dark ? "light" : "dark" }),
      },
      { name: t("app.store"), keywords: t("search.keywords.store"), icon: "store", run: () => open("store") },
    ];
    actions
      .filter((a) => score(a.name, a.keywords) >= 0 && !r.some((x) => x.title === a.name))
      .forEach((a) =>
        r.push({
          key: `action-${a.name}`,
          group: t("search.actions"),
          title: a.name,
          icon: (
            <span className="search-icon">
              <Icon name={a.icon} size={18} />
            </span>
          ),
          run: a.run,
        }),
      );
    found.forEach((f) =>
      r.push({
        key: `file-${f.path}`,
        group: t("app.files"),
        title: f.name,
        subtitle: f.location,
        icon: (
          <span className="search-icon file">
            <Icon name={fileIcon(f)} size={18} />
          </span>
        ),
        run: () => openFile(f),
      }),
    );
    return r;
  }, [query, apps, found, settings.theme, t]);

  const go = (r?: Result) => {
    if (!r) return;
    r.run();
    close();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      if (query) setQuery("");
      else close();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelected((s) => Math.min(results.length - 1, s + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelected((s) => Math.max(0, s - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(results[selected]);
    }
  };

  let previousGroup = "";
  return (
    <section className="search-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className={`search ${results.length ? "with-results" : ""}`} onKeyDown={onKey}>
        <label className="search-field">
          <Icon name="search" size={22} />
          <input ref={field} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("search.placeholder")} aria-label={t("common.search")} />
        </label>
        {results.length > 0 && (
          <div className="search-results" role="listbox">
            {results.map((r, i) => {
              const heading = r.group !== previousGroup ? <p className="search-group">{r.group}</p> : null;
              previousGroup = r.group;
              return (
                <div key={r.key}>
                  {heading}
                  <button role="option" aria-selected={i === selected} className={i === selected ? "chosen" : ""} onPointerMove={() => setSelected(i)} onClick={() => go(r)}>
                    {r.icon}
                    <span className="search-text">
                      <strong>{r.title}</strong>
                      {r.subtitle && <small>{r.subtitle}</small>}
                    </span>
                    {i === selected && <kbd>↵</kbd>}
                  </button>
                </div>
              );
            })}
          </div>
        )}
        {query.trim() && results.length === 0 && <p className="search-empty">{t("search.nothing", { query: query.trim() })}</p>}
      </div>
    </section>
  );
}
