import { useEffect, useMemo, useRef, useState } from "react";
import { installer, openSocket, type InstallDisk } from "../api";
import { useAlba } from "../context";
import { errorText, LANGUAGE_NAMES, type Language, language, setLanguage, formatSize, tMaybe, useT } from "../i18n";
import { Icon } from "../components/Icon";

type Step = "welcome" | "region" | "disk" | "account" | "summary" | "installing" | "done" | "failed";
const STEPS = ["welcome", "region", "disk", "account", "summary", "installing"] as const;

function usernameFrom(name: string) {
  const base = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/\s+/)[0]
    ?.replace(/[^a-z0-9_-]/g, "");
  return base && /^[a-z_]/.test(base) ? base.slice(0, 32) : "";
}

/** The Alba OS installer: erases the chosen disk and installs the system. */
export function Installer() {
  const t = useT();
  const { power, confirm, changeSettings } = useAlba();
  const [step, setStep] = useState<Step>("welcome");
  const [timezones, setTimezones] = useState<string[]>([]);
  const [keyboards, setKeyboards] = useState<string[]>([]);
  const [languages, setLanguages] = useState<Language[]>(["pt-BR", "en"]);
  const [disks, setDisks] = useState<InstallDisk[] | null>(null);
  const [diskError, setDiskError] = useState("");
  const [timezone, setTimezone] = useState("America/Sao_Paulo");
  const [keyboard, setKeyboard] = useState(language() === "en" ? "us" : "br");
  const [disk, setDisk] = useState("");
  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [usernameEdited, setUsernameEdited] = useState(false);
  const [hostname, setHostname] = useState("alba");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState("");
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [showLog, setShowLog] = useState(false);
  const logEnd = useRef<HTMLDivElement>(null);

  useEffect(() => {
    installer
      .options()
      .then((r) => {
        setTimezones(r.timezones);
        setKeyboards(r.keyboards);
        setLanguages(r.languages);
        setTimezone(r.default_timezone);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (step !== "disk") return;
    setDisks(null);
    installer
      .disks()
      .then((r) => {
        setDisks(r.disks);
        if (r.disks.length === 1) setDisk(r.disks[0].path);
      })
      .catch((e) => setDiskError(errorText(e)));
  }, [step]);

  useEffect(() => {
    if (!usernameEdited) setUsername(usernameFrom(fullName));
  }, [fullName, usernameEdited]);

  useEffect(() => {
    logEnd.current?.scrollIntoView({ block: "end" });
  }, [log, showLog]);

  const chooseLanguage = (l: Language) => {
    setLanguage(l);
    changeSettings({ language: l });
    if (!keyboards.length || keyboard === "br" || keyboard === "us") setKeyboard(l === "en" ? "us" : "br");
  };

  const usernameValid = /^[a-z_][a-z0-9_-]{0,31}$/.test(username) && !["root", "alba"].includes(username);
  const hostnameValid = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/.test(hostname);
  const passwordOk = password.length >= 4 && password === password2;
  const accountOk = fullName.trim().length > 0 && usernameValid && hostnameValid && passwordOk;
  const chosenDisk = useMemo(() => disks?.find((d) => d.path === disk), [disks, disk]);
  const index = STEPS.indexOf(step === "done" || step === "failed" ? "installing" : (step as (typeof STEPS)[number]));

  async function install() {
    const ok = await confirm({
      title: t("installer.confirmTitle"),
      text: t("installer.confirmText", { model: chosenDisk?.model || "", disk }),
      ok: t("installer.eraseAndInstall"),
      danger: true,
    });
    if (!ok) return;
    setStep("installing");
    setLog([]);
    setError("");
    const ws = openSocket("/ws/install");
    ws.onopen = () =>
      ws.send(JSON.stringify({ disk, full_name: fullName.trim(), user: username, password, hostname, timezone, keyboard, language: language() }));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === "line") {
        const p = /^PROGRESS (\d+) (\w+)/.exec(msg.text);
        const e = /^ERROR (\w+)/.exec(msg.text);
        if (p) {
          setProgress(Number(p[1]));
          setStage(p[2]);
        } else {
          if (e) setError(errorText({ code: e[1] }));
          setLog((l) => [...l.slice(-400), msg.text]);
        }
      } else if (msg.type === "exit") {
        if (msg.code === 0) {
          setProgress(100);
          setStep("done");
        } else {
          setStep("failed");
          setShowLog(true);
        }
      } else if (msg.type === "error") {
        setError(errorText({ code: msg.code }));
        setStep("failed");
      }
    };
    ws.onerror = () => {
      setLog((l) => [...l, t("installer.connectionLost")]);
      setStep("failed");
    };
  }

  const back = (to: Step) => <button onClick={() => setStep(to)}>{t("common.back")}</button>;
  const next = (to: Step, disabled = false) => (
    <button className="primary" disabled={disabled} onClick={() => setStep(to)}>
      {t("common.next")} <Icon name="chevron" size={16} />
    </button>
  );

  return (
    <div className="app-installer">
      <aside className="installer-steps">
        <div className="installer-brand">
          <Icon name="logo" size={34} strokeWidth={1.5} />
          <strong>Alba OS</strong>
        </div>
        <ol>
          {STEPS.map((s, i) => (
            <li key={s} className={i === index ? "current" : i < index ? "done" : ""}>
              <span>{i < index ? <Icon name="check" size={13} /> : i + 1}</span>
              {t(`installer.step.${s}`)}
            </li>
          ))}
        </ol>
      </aside>

      <section className="installer-body">
        {step === "welcome" && (
          <div className="installer-screen">
            <div className="installer-hero">
              <Icon name="logo" size={64} strokeWidth={1.3} />
            </div>
            <h1>{t("installer.welcome")}</h1>
            <p>{t("installer.welcomeText")}</p>
            <div className="field">
              <span>{t("settings.language")}</span>
              <div className="setting-group">
                {languages.map((l) => (
                  <button type="button" role="radio" aria-checked={language() === l} key={l} className={`option-list ${language() === l ? "chosen" : ""}`} onClick={() => chooseLanguage(l)}>
                    <Icon name="globe" size={18} />
                    <span>{LANGUAGE_NAMES[l]}</span>
                    {language() === l && <Icon name="check" size={17} />}
                  </button>
                ))}
              </div>
            </div>
            <div className="installer-actions">
              <button className="primary" onClick={() => setStep("region")}>
                {t("installer.start")} <Icon name="chevron" size={16} />
              </button>
            </div>
          </div>
        )}

        {step === "region" && (
          <div className="installer-screen">
            <h1>{t("installer.step.region")}</h1>
            <label className="field">
              <span>{t("installer.timezone")}</span>
              <select value={timezone} onChange={(e) => setTimezone(e.target.value)}>
                {(timezones.length ? timezones : [timezone]).map((z) => (
                  <option key={z} value={z}>
                    {z.replace(/_/g, " ")}
                  </option>
                ))}
              </select>
            </label>
            <div className="field">
              <span>{t("settings.keyboard")}</span>
              <div className="setting-group">
                {keyboards.map((k) => (
                  <button type="button" role="radio" aria-checked={keyboard === k} key={k} className={`option-list ${keyboard === k ? "chosen" : ""}`} onClick={() => setKeyboard(k)}>
                    <Icon name="keyboard" size={18} />
                    <span>{tMaybe(`keyboard.${k}`) || k}</span>
                    {keyboard === k && <Icon name="check" size={17} />}
                  </button>
                ))}
              </div>
            </div>
            <div className="installer-actions">
              {back("welcome")}
              {next("disk")}
            </div>
          </div>
        )}

        {step === "disk" && (
          <div className="installer-screen">
            <h1>{t("installer.whereTitle")}</h1>
            <p>{t("installer.whereText")}</p>
            {diskError && <p className="toast-error">{diskError}</p>}
            {!disks && !diskError && <p className="hint">{t("installer.searchingDisks")}</p>}
            {disks && disks.length === 0 && <p className="toast-error">{t("installer.noDisks")}</p>}
            <div className="setting-group">
              {disks?.map((d) => (
                <button type="button" role="radio" aria-checked={disk === d.path} key={d.path} className={`option-list disk ${disk === d.path ? "chosen" : ""}`} onClick={() => setDisk(d.path)}>
                  <Icon name="disk" size={22} />
                  <span>
                    <strong>{d.model || t("common.unknown")}</strong>
                    <small>
                      {d.path} · {formatSize(d.size)}
                      {d.removable ? ` · ${t("installer.removable")}` : ""}
                    </small>
                  </span>
                  {disk === d.path && <Icon name="check" size={17} />}
                </button>
              ))}
            </div>
            <div className="installer-actions">
              {back("region")}
              {next("account", !disk)}
            </div>
          </div>
        )}

        {step === "account" && (
          <div className="installer-screen">
            <h1>{t("installer.step.account")}</h1>
            <div className="field-pair">
              <label className="field">
                <span>{t("installer.yourName")}</span>
                <input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder={t("installer.namePlaceholder")} autoFocus />
              </label>
              <label className="field">
                <span>{t("installer.username")}</span>
                <input
                  value={username}
                  onChange={(e) => {
                    setUsernameEdited(true);
                    setUsername(e.target.value.toLowerCase());
                  }}
                  aria-invalid={!!username && !usernameValid}
                />
                {username && !usernameValid && <small className="error">{t("installer.usernameRule")}</small>}
              </label>
              <label className="field">
                <span>{t("common.password")}</span>
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
                {password && password.length < 4 && <small className="error">{t("installer.passwordRule")}</small>}
              </label>
              <label className="field">
                <span>{t("installer.repeatPassword")}</span>
                <input type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} />
                {password2 && password !== password2 && <small className="error">{t("installer.passwordsDiffer")}</small>}
              </label>
              <label className="field">
                <span>{t("installer.computerName")}</span>
                <input value={hostname} onChange={(e) => setHostname(e.target.value)} aria-invalid={!hostnameValid} />
              </label>
            </div>
            <div className="installer-actions">
              {back("disk")}
              {next("summary", !accountOk)}
            </div>
          </div>
        )}

        {step === "summary" && (
          <div className="installer-screen">
            <h1>{t("installer.readyTitle")}</h1>
            <div className="setting-group">
              {[
                [t("installer.disk"), t("installer.diskSummary", { model: chosenDisk?.model || "", disk, size: formatSize(chosenDisk?.size) })],
                [t("settings.language"), LANGUAGE_NAMES[language()]],
                [t("installer.timezone"), timezone.replace(/_/g, " ")],
                [t("settings.keyboard"), tMaybe(`keyboard.${keyboard}`) || keyboard],
                [t("installer.account"), `${fullName} (${username})`],
                [t("installer.computer"), hostname],
              ].map(([k, v]) => (
                <div className="setting-row" key={k}>
                  <span>{k}</span>
                  <strong>{v}</strong>
                </div>
              ))}
            </div>
            <div className="installer-actions">
              {back("account")}
              <button className="primary danger" onClick={install}>
                <Icon name="install" size={16} /> {t("installer.installNow")}
              </button>
            </div>
          </div>
        )}

        {(step === "installing" || step === "done" || step === "failed") && (
          <div className="installer-screen">
            <h1>{step === "done" ? t("installer.doneTitle") : step === "failed" ? t("installer.failedTitle") : t("installer.installingTitle")}</h1>
            <p>
              {step === "done"
                ? t("installer.doneText")
                : step === "failed"
                  ? error || t("installer.failedText")
                  : tMaybe(`installer.stage.${stage}`) || t("installer.stage.preparing")}
            </p>
            <div className={`progress-bar ${step}`}>
              <span style={{ width: `${progress}%` }} />
            </div>
            <button className="link" onClick={() => setShowLog(!showLog)}>
              {showLog ? t("installer.hideDetails") : t("installer.showDetails")}
            </button>
            {showLog && (
              <pre className="install-log">
                {log.join("\n")}
                <div ref={logEnd} />
              </pre>
            )}
            {step === "done" && (
              <div className="installer-actions">
                <button className="primary" onClick={() => power("restart")}>
                  <Icon name="restart" size={16} /> {t("installer.restartNow")}
                </button>
              </div>
            )}
            {step === "failed" && <div className="installer-actions">{back("summary")}</div>}
          </div>
        )}
      </section>
    </div>
  );
}
