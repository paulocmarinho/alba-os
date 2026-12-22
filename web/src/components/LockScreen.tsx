import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { clockTime, dateWithoutYear, initials, useAlba } from "../context";
import { useT } from "../i18n";
import { wallpaperCredit } from "../wallpapers";
import { Icon } from "./Icon";

/** Alba's lock screen: date on top, big clock, user and password below. */
export function LockScreen({ onUnlock }: { onUnlock: () => void }) {
  const t = useT();
  const { now, system, power, settings } = useAlba();
  const credit = wallpaperCredit(settings);
  const [password, setPassword] = useState("");
  const [error, setError] = useState(false);
  const [checking, setChecking] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const focus = () => field.current?.focus();
    focus();
    window.addEventListener("keydown", focus);
    return () => window.removeEventListener("keydown", focus);
  }, []);

  async function unlock(e: React.FormEvent) {
    e.preventDefault();
    if (checking) return;
    setChecking(true);
    try {
      const r = await api.authenticate(password);
      if (r.ok) {
        onUnlock();
        return;
      }
    } catch {
      // treated as a wrong password
    }
    setError(true);
    setPassword("");
    setChecking(false);
    window.setTimeout(() => setError(false), 600);
  }

  return (
    <section className="lock-screen" aria-label={t("lock.title")}>
      {credit && (
        <div className="lock-credit" aria-label={t("lock.aboutPhoto")}>
          <span className="lock-credit-icon">
            <Icon name="pin" size={15} />
          </span>
          <strong>{credit.place}</strong>
          <small>{t("lock.photoBy", { author: credit.author, source: credit.source })}</small>
        </div>
      )}
      <div className="lock-clock">
        <span className="lock-date">{dateWithoutYear(now)}</span>
        <span className="lock-time">{clockTime(now, settings.clock_24h)}</span>
      </div>

      <form autoComplete="off" className={`lock-enter ${error ? "error" : ""}`} onSubmit={unlock}>
        <div className="lock-avatar">{initials(system.full_name)}</div>
        <strong>{system.full_name}</strong>
        <label className="lock-password">
          <input
            ref={field}
            type="password"
            placeholder={t("lock.enterPassword")}
            aria-label={t("common.password")}
            value={password}
            autoFocus
            onChange={(e) => setPassword(e.target.value)}
          />
          <button type="submit" aria-label={t("lock.unlock")} disabled={checking}>
            <Icon name="chevron" size={18} />
          </button>
        </label>
        <small>{error ? t("error.wrong_password") : checking ? t("lock.checking") : t("lock.pressEnter")}</small>
      </form>

      <div className="lock-power">
        <button onClick={() => power("restart")} aria-label={t("power.restart")}>
          <Icon name="restart" size={18} />
        </button>
        <button onClick={() => power("shutdown")} aria-label={t("power.shutdown")}>
          <Icon name="power" size={18} />
        </button>
      </div>
    </section>
  );
}
