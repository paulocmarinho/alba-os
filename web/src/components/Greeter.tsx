import { useEffect, useRef, useState } from "react";
import { clockTime, dateWithoutYear, initials } from "../context";
import { fromShell, toShell } from "../bridge";
import { errorText, useT } from "../i18n";
import { WALLPAPERS } from "../wallpapers";
import { Icon } from "./Icon";

type Account = { login: string; name: string };

/**
 * Alba's login screen (before any session): choose the account and type the password.
 * Runs without the server, in a local page opened by alba-greeter (which talks to greetd).
 * The language comes in the page address (?lang=), from /etc/alba/language.
 */
export function Greeter() {
  const t = useT();
  const credit = WALLPAPERS[0].credit!;
  const [now, setNow] = useState(new Date());
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [state, setState] = useState<"" | "checking" | "entering">("");
  const [error, setError] = useState("");
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    const stop = fromShell((m) => {
      if (m.type === "accounts") {
        const list: Account[] = m.accounts || [];
        setAccounts(list);
        setChosen((c) => c ?? (m.last && list.some((a) => a.login === m.last) ? m.last : list.length === 1 ? list[0].login : null));
      } else if (m.type === "result") {
        if (m.ok) setState("entering");
        else {
          setState("");
          setError(errorText({ code: m.error || "wrong_password" }));
          setPassword("");
          window.setTimeout(() => field.current?.focus(), 30);
        }
      }
    });
    toShell({ type: "ready" });
    return () => {
      window.clearInterval(timer);
      stop();
    };
  }, []);

  useEffect(() => {
    if (chosen) window.setTimeout(() => field.current?.focus(), 30);
  }, [chosen]);

  const account = accounts.find((a) => a.login === chosen);

  function logIn(e: React.FormEvent) {
    e.preventDefault();
    if (!account || state) return;
    setError("");
    setState("checking");
    toShell({ type: "login", login: account.login, password });
  }

  return (
    <section className="lock-screen greeter-screen" aria-label={t("greeter.title")}>
      <div className="lock-credit" aria-label={t("lock.aboutPhoto")}>
        <span className="lock-credit-icon">
          <Icon name="pin" size={15} />
        </span>
        <strong>{credit.place}</strong>
        <small>{t("lock.photoBy", { author: credit.author, source: credit.source })}</small>
      </div>
      <div className="lock-clock">
        <span className="lock-date">{dateWithoutYear(now)}</span>
        <span className="lock-time">{clockTime(now)}</span>
      </div>

      {account ? (
        <form autoComplete="off" className={`lock-enter ${error ? "error" : ""}`} onSubmit={logIn}>
          <div className="lock-avatar">{initials(account.name)}</div>
          <strong>{account.name}</strong>
          <label className="lock-password">
            <input
              ref={field}
              type="password"
              placeholder={t("lock.enterPassword")}
              aria-label={t("common.password")}
              value={password}
              disabled={!!state}
              onChange={(e) => setPassword(e.target.value)}
            />
            <button type="submit" aria-label={t("greeter.logIn")} disabled={!!state}>
              <Icon name="chevron" size={18} />
            </button>
          </label>
          <small>{state === "entering" ? t("greeter.loggingIn") : state === "checking" ? t("lock.checking") : error || t("greeter.pressEnter")}</small>
          {accounts.length > 1 && !state && (
            <button type="button" className="greeter-other" onClick={() => (setChosen(null), setPassword(""), setError(""))}>
              <Icon name="user" size={15} /> {t("greeter.otherAccount")}
            </button>
          )}
        </form>
      ) : (
        <div className="greeter-accounts" role="list" aria-label={t("greeter.accounts")}>
          {accounts.map((a) => (
            <button key={a.login} role="listitem" className="greeter-account" onClick={() => setChosen(a.login)}>
              <span className="lock-avatar">{initials(a.name)}</span>
              <strong>{a.name}</strong>
            </button>
          ))}
        </div>
      )}

      <div className="lock-power">
        <button onClick={() => toShell({ type: "power", action: "restart" })} aria-label={t("power.restart")}>
          <Icon name="restart" size={18} />
        </button>
        <button onClick={() => toShell({ type: "power", action: "shutdown" })} aria-label={t("power.shutdown")}>
          <Icon name="power" size={18} />
        </button>
      </div>
    </section>
  );
}
