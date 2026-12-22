import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppIcon } from "../components/AppArt";
import { type StoreApp, type StoreDetails, type StoreInstalled, type StoreTask, type Storefront, store } from "../api";
import { Icon } from "../components/Icon";
import { useAlba } from "../context";
import { onEvent, toShell } from "../bridge";
import { errorText, formatSize, type MessageKey, t, useT } from "../i18n";

type View = { kind: "home" } | { kind: "search"; term: string } | { kind: "app"; id: string } | { kind: "installed" };

/** Colour of the featured banner (the featured app's own brand colour). */
const FEATURED_COLOR = "#1db954";

/** Alba Store: Flathub apps, installed only for this user, without a password. */
export function Store({ openApp, nonce }: { openApp?: string; nonce?: number } = {}) {
  const t = useT();
  const { toast } = useAlba();
  const [view, setView] = useState<View>(openApp ? { kind: "app", id: openApp } : { kind: "home" });
  // A request from outside (e.g. `alba-app store '{"app": "com.spotify.Client"}'`): go straight to the app.
  useEffect(() => {
    if (openApp && nonce) setView({ kind: "app", id: openApp });
  }, [openApp, nonce]);
  const [history, setHistory] = useState<View[]>([]);
  const [query, setQuery] = useState("");
  const [installed, setInstalled] = useState<StoreInstalled[]>([]);
  const [tasks, setTasks] = useState<Record<string, StoreTask>>({});
  const [updates, setUpdates] = useState<string[]>([]);

  const reloadInstalled = useCallback(() => {
    store
      .installed()
      .then((r) => {
        setInstalled(r.apps);
        setTasks(r.tasks);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    reloadInstalled();
    store.updates().then((r) => setUpdates(r.apps)).catch(() => {});
    return onEvent((m) => {
      if (m.type === "store" && m.tasks) setTasks(m.tasks);
      if (m.type === "apps_changed") {
        reloadInstalled();
        store.updates().then((r) => setUpdates(r.apps)).catch(() => {});
      }
    });
  }, [reloadInstalled]);

  const installedIds = useMemo(() => new Set(installed.map((a) => a.id)), [installed]);

  const go = (v: View) => {
    setHistory((h) => [...h, view]);
    setView(v);
  };
  const back = () => {
    setHistory((h) => {
      const previous = h[h.length - 1];
      setView(previous || { kind: "home" });
      return h.slice(0, -1);
    });
  };

  const actions: Actions = {
    isInstalled: (id) => installedIds.has(id),
    task: (id) => tasks[id],
    install: (a) => store.install(a.id, a.name).catch((e) => toast(errorText(e))),
    remove: (a) => store.remove(a.id, a.name).catch((e) => toast(errorText(e))),
    open: (id) => toShell({ type: "launch", desktop: `${id}.desktop` }),
    show: (id) => go({ kind: "app", id }),
  };

  const search = (e: React.FormEvent) => {
    e.preventDefault();
    const term = query.trim();
    if (term) go({ kind: "search", term });
  };

  return (
    <div className="store-app">
      <aside className="store-sidebar">
        <div className="store-brand">
          <AppIcon id="store" />
          <strong>Alba Store</strong>
        </div>
        <form className="store-search" onSubmit={search}>
          <Icon name="search" size={15} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("launchpad.search")} aria-label={t("launchpad.search")} />
        </form>
        <nav>
          <button className={view.kind !== "installed" ? "active" : ""} onClick={() => go({ kind: "home" })}>
            <Icon name="grid" size={17} /> {t("store.discover")}
          </button>
          <button className={view.kind === "installed" ? "active" : ""} onClick={() => go({ kind: "installed" })}>
            <Icon name="download" size={17} /> {t("store.installed")}
            {updates.length > 0 && <span className="store-badge">{updates.length}</span>}
          </button>
        </nav>
        <p className="store-footer">{t("store.footer")}</p>
      </aside>
      <main className="store-content">
        {history.length > 0 && view.kind !== "home" && (
          <button className="store-back" onClick={back}>
            ‹ {t("common.back")}
          </button>
        )}
        {view.kind === "home" && <Home actions={actions} />}
        {view.kind === "search" && <SearchResults term={view.term} actions={actions} />}
        {view.kind === "app" && <AppPage id={view.id} actions={actions} />}
        {view.kind === "installed" && <Installed apps={installed} updates={updates} tasks={tasks} actions={actions} />}
      </main>
    </div>
  );
}

type Actions = {
  isInstalled: (id: string) => boolean;
  task: (id: string) => StoreTask | undefined;
  install: (a: { id: string; name: string }) => void;
  remove: (a: { id: string; name: string }) => void;
  open: (id: string) => void;
  show: (id: string) => void;
};

/** Progress text of a running store task. */
function taskText(task: StoreTask) {
  return t(`store.step.${task.step}` as MessageKey);
}

function StoreIcon({ src, name, size = 56 }: { src: string | null; name: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed)
    return (
      <span className="store-icon-empty" style={{ width: size, height: size, fontSize: size * 0.42 }}>
        {name.slice(0, 1).toUpperCase()}
      </span>
    );
  return <img className="store-icon" src={src} alt="" width={size} height={size} onError={() => setFailed(true)} draggable={false} />;
}

function ActionButton({ app, actions, large }: { app: { id: string; name: string }; actions: Actions; large?: boolean }) {
  const t = useT();
  const task = actions.task(app.id);
  if (task && task.state === "running")
    return (
      <span className={`store-progress ${large ? "large" : ""}`} title={taskText(task)}>
        <span style={{ width: `${Math.max(4, task.progress)}%` }} />
        <em>{task.progress > 0 ? `${task.progress}%` : taskText(task)}</em>
      </span>
    );
  if (actions.isInstalled(app.id))
    return (
      <button
        className={`store-button open-action ${large ? "large" : ""}`}
        onClick={(e) => {
          e.stopPropagation();
          actions.open(app.id);
        }}
      >
        {t("common.open")}
      </button>
    );
  return (
    <button
      className={`store-button ${large ? "large" : ""}`}
      onClick={(e) => {
        e.stopPropagation();
        actions.install(app);
      }}
    >
      {t("store.install")}
    </button>
  );
}

function Card({ app, actions }: { app: StoreApp; actions: Actions }) {
  return (
    <div className="store-card" role="button" tabIndex={0} onClick={() => actions.show(app.id)} onKeyDown={(e) => e.key === "Enter" && actions.show(app.id)}>
      <StoreIcon src={app.icon} name={app.name} />
      <div className="store-card-text">
        <strong>{app.name}</strong>
        <small>{app.summary}</small>
      </div>
      <ActionButton app={app} actions={actions} />
    </div>
  );
}

function Loading({ text }: { text?: string }) {
  const t = useT();
  return (
    <div className="store-loading">
      <span className="store-spinner" /> {text || t("common.loading")}
    </div>
  );
}

function Failure({ text, retry }: { text: string; retry: () => void }) {
  const t = useT();
  return (
    <div className="store-failure">
      <p>{text}</p>
      <button className="store-button" onClick={retry}>
        {t("common.retry")}
      </button>
    </div>
  );
}

function Home({ actions }: { actions: Actions }) {
  const t = useT();
  const [front, setFront] = useState<Storefront | null>(null);
  const [error, setError] = useState("");
  const load = () => {
    setError("");
    store.storefront().then(setFront).catch((e) => setError(errorText(e)));
  };
  useEffect(load, []);
  if (error) return <Failure text={error} retry={load} />;
  if (!front) return <Loading text={t("store.opening")} />;
  const f = front.featured;
  return (
    <div className="store-home">
      <section className="store-featured" style={{ "--color": FEATURED_COLOR } as React.CSSProperties} onClick={() => actions.show(f.id)}>
        <div>
          <small>{t("store.featured")}</small>
          <h1>{f.name}</h1>
          <p>{t("store.featuredText")}</p>
          <ActionButton app={f} actions={actions} large />
        </div>
        <StoreIcon src={f.icon} name={f.name} size={132} />
      </section>
      {front.sections.map((s) => (
        <section key={s.id} className="store-section">
          <h2>{t(`store.section.${s.id}`)}</h2>
          <div className="store-grid">
            {s.apps.map((a) => (
              <Card key={a.id} app={a} actions={actions} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function SearchResults({ term, actions }: { term: string; actions: Actions }) {
  const t = useT();
  const [apps, setApps] = useState<StoreApp[] | null>(null);
  const [error, setError] = useState("");
  const load = () => {
    setApps(null);
    setError("");
    store
      .search(term)
      .then((r) => setApps(r.apps))
      .catch((e) => setError(errorText(e)));
  };
  useEffect(load, [term]);
  if (error) return <Failure text={error} retry={load} />;
  if (!apps) return <Loading text={t("store.searching", { term })} />;
  return (
    <section className="store-section">
      <h2>{t("store.resultsFor", { term })}</h2>
      {apps.length === 0 ? (
        <p className="store-empty">{t("store.nothingFound")}</p>
      ) : (
        <div className="store-grid">
          {apps.map((a) => (
            <Card key={a.id} app={a} actions={actions} />
          ))}
        </div>
      )}
    </section>
  );
}

function AppPage({ id, actions }: { id: string; actions: Actions }) {
  const t = useT();
  const [d, setD] = useState<StoreDetails | null>(null);
  const [error, setError] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const screenshots = useRef<HTMLDivElement>(null);
  const load = () => {
    setError("");
    store.app(id).then(setD).catch((e) => setError(errorText(e)));
  };
  useEffect(load, [id]);
  if (error) return <Failure text={error} retry={load} />;
  if (!d) return <Loading />;
  const installed = actions.isInstalled(d.id);
  const task = actions.task(d.id);
  return (
    <article className="store-page">
      <header>
        <StoreIcon src={d.icon} name={d.name} size={96} />
        <div>
          <h1>{d.name}</h1>
          <p>{d.summary}</p>
          <small>
            {d.developer}
            {d.verified && <span className="store-verified"> ✓ {t("store.verified")}</span>}
          </small>
        </div>
        <div className="store-page-actions">
          <ActionButton app={d} actions={actions} large />
          {installed && !(task && task.state === "running") && (
            <button className="store-button remove" onClick={() => actions.remove(d)}>
              {t("common.remove")}
            </button>
          )}
        </div>
      </header>
      {d.screenshots.length > 0 && (
        <div className="store-screenshots" ref={screenshots}>
          {d.screenshots.map((s) => (
            <img key={s} src={s} alt="" loading="lazy" onClick={() => setPhoto(s)} draggable={false} />
          ))}
        </div>
      )}
      <div className="store-page-body">
        <div className="store-description">
          {d.description.split("\n\n").map((p, i) => (
            <p key={i}>{p}</p>
          ))}
        </div>
        <dl className="store-info">
          {d.version && (
            <>
              <dt>{t("common.version")}</dt>
              <dd>{d.version}</dd>
            </>
          )}
          {!!d.download_size && (
            <>
              <dt>{t("store.download")}</dt>
              <dd>{formatSize(d.download_size)}</dd>
            </>
          )}
          {!!d.installed_size && (
            <>
              <dt>{t("store.installedSize")}</dt>
              <dd>{formatSize(d.installed_size)}</dd>
            </>
          )}
          {d.license && (
            <>
              <dt>{t("store.license")}</dt>
              <dd>{d.license.startsWith("LicenseRef-proprietary") ? t("store.proprietary") : d.license}</dd>
            </>
          )}
          <dt>{t("store.identifier")}</dt>
          <dd className="store-id">{d.id}</dd>
        </dl>
      </div>
      {photo && (
        <div className="store-photo" onClick={() => setPhoto(null)}>
          <img src={photo} alt="" />
        </div>
      )}
    </article>
  );
}

function Installed({ apps, updates, tasks, actions }: { apps: StoreInstalled[]; updates: string[]; tasks: Record<string, StoreTask>; actions: Actions }) {
  const t = useT();
  const [icons, setIcons] = useState<Record<string, string | null>>({});
  useEffect(() => {
    apps.forEach((a) => {
      if (a.id in icons) return;
      store
        .app(a.id)
        .then((d) => setIcons((i) => ({ ...i, [a.id]: d.icon })))
        .catch(() => setIcons((i) => ({ ...i, [a.id]: null })));
    });
  }, [apps]);
  const updating = tasks["*"]?.state === "running";
  return (
    <section className="store-section">
      <div className="store-title-row">
        <h2>{t("store.installed")}</h2>
        {updates.length > 0 &&
          (updating ? (
            <span className="store-progress">
              <span style={{ width: `${Math.max(4, tasks["*"].progress)}%` }} />
              <em>{t("store.updating")}</em>
            </span>
          ) : (
            <button className="store-button" onClick={() => store.updateAll()}>
              {t("store.updateAll", { count: updates.length })}
            </button>
          ))}
      </div>
      {apps.length === 0 ? (
        <p className="store-empty">{t("store.noneInstalled")}</p>
      ) : (
        <div className="store-list">
          {apps.map((a) => (
            <div key={a.id} className="store-row" onClick={() => actions.show(a.id)}>
              <StoreIcon src={icons[a.id] ?? null} name={a.name} size={44} />
              <div className="store-card-text">
                <strong>{a.name}</strong>
                <small>
                  {[a.version && t("store.versionN", { version: a.version }), a.size, updates.includes(a.id) && t("store.updateAvailable")].filter(Boolean).join(" · ")}
                </small>
              </div>
              <ActionButton app={a} actions={actions} />
              {!(tasks[a.id]?.state === "running") && (
                <button
                  className="store-button remove"
                  onClick={(e) => {
                    e.stopPropagation();
                    actions.remove(a);
                  }}
                >
                  {t("common.remove")}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
