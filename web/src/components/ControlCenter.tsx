import { useEffect, useState } from "react";
import { api, network, type Audio, type NetworkStatus } from "../api";
import { clockTime, dateWithoutYear, useAlba } from "../context";
import { useT } from "../i18n";
import { Icon, type IconName } from "./Icon";
import { musicCommand } from "../apps/Music";

export function Switch({ on, onChange, label }: { on: boolean; onChange: () => void; label: string }) {
  return (
    <button className={`switch ${on ? "on" : ""}`} role="switch" aria-checked={on} aria-label={label} onClick={onChange}>
      <span />
    </button>
  );
}

export function Slider({ value, onChange, label, icon }: { value: number; onChange: (v: number) => void; label: string; icon: IconName }) {
  return (
    <div className="slider-wrap">
      <span className="slider-fill" style={{ width: `${value}%` }} />
      <Icon name={icon} size={18} />
      <input type="range" min={0} max={100} value={value} aria-label={label} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

/** Control Center: network, theme, volume and power — all real. */
export function ControlCenter({ close }: { close: () => void }) {
  const t = useT();
  const { now, settings, changeSettings, open, lock, power, system, nowPlaying } = useAlba();
  const [net, setNet] = useState<NetworkStatus | null>(null);
  const [audio, setAudio] = useState<Audio | null>(null);

  useEffect(() => {
    network.status().then(setNet).catch(() => {});
    api.audio().then(setAudio).catch(() => {});
  }, []);

  const dark = settings.theme === "dark";
  const connection = net?.wifi?.name || net?.wired?.name || net?.addresses[0];

  return (
    <aside className="control-center" aria-label={t("bar.controlCenter")}>
      <div className="control-heading">
        <div>
          <span>{dateWithoutYear(now)}</span>
          <strong>{clockTime(now, settings.clock_24h)}</strong>
        </div>
        <button onClick={close} aria-label={t("control.close")}>
          <Icon name="chevron" size={18} />
        </button>
      </div>

      <div className="control-grid blocks">
        <button className={`control-tile ${net?.online ? "on" : ""}`} onClick={() => open("settings", { section: "network" })}>
          <span className="round-icon">
            <Icon name="wifi" size={18} />
          </span>
          <span>
            <strong>{t("bar.network")}</strong>
            <small>{net ? (net.online ? connection || t("control.connected") : t("bar.offline")) : t("control.checking")}</small>
          </span>
        </button>
        <button className={`control-tile ${dark ? "on" : ""}`} onClick={() => changeSettings({ theme: dark ? "light" : "dark" })} aria-pressed={dark}>
          <span className="round-icon">
            <Icon name="moon" size={18} />
          </span>
          <span>
            <strong>{t("control.darkMode")}</strong>
            <small>{dark ? t("common.on") : t("common.off")}</small>
          </span>
        </button>
        <button className="control-tile wide" onClick={() => open("settings", { section: "appearance" })}>
          <span className="round-icon">
            <Icon name="palette" size={18} />
          </span>
          <span>
            <strong>{t("control.appearance")}</strong>
            <small>{t("control.appearanceHint")}</small>
          </span>
        </button>
      </div>

      {nowPlaying && (
        <div className="playing-card" style={{ "--cover-color": nowPlaying.color || "#6c5bd4" } as React.CSSProperties}>
          <button className="playing-cover" onClick={() => open("music")} aria-label={t("control.openSleeve")}>
            {nowPlaying.cover ? <img src={nowPlaying.cover} alt="" draggable={false} /> : <Icon name="music" size={22} />}
          </button>
          <span className="playing-text">
            <small>Sleeve</small>
            <strong>{nowPlaying.title}</strong>
            <span>{nowPlaying.artist}</span>
          </span>
          <span className="playing-buttons">
            <button onClick={() => musicCommand("previous")} aria-label={t("control.previous")}>
              <span className="mirrored">
                <Icon name="skip" size={16} />
              </span>
            </button>
            <button onClick={() => musicCommand("toggle")} aria-label={nowPlaying.playing ? t("control.pause") : t("control.play")}>
              <Icon name={nowPlaying.playing ? "pause" : "play"} size={18} />
            </button>
            <button onClick={() => musicCommand("next")} aria-label={t("control.next")}>
              <Icon name="skip" size={16} />
            </button>
          </span>
        </div>
      )}

      <div className="control-slider-card">
        <label>
          {t("sound.title")} {audio && !audio.available && <em>· {t("control.noAudioOutput")}</em>}
        </label>
        <Slider
          icon="volume"
          label={t("sound.volume")}
          value={audio?.volume ?? 0}
          onChange={(v) => {
            setAudio((a) => (a ? { ...a, volume: v } : a));
            api.setAudio({ volume: v, beep: true }).then(setAudio).catch(() => {});
          }}
        />
      </div>

      <div className="power-card">
        {!system.live && (
          <button onClick={lock}>
            <Icon name="lock" size={18} /> {t("control.lock")}
          </button>
        )}
        <button onClick={() => power("restart")}>
          <Icon name="restart" size={18} /> {t("power.restart")}
        </button>
        <button className="danger" onClick={() => power("shutdown")}>
          <Icon name="power" size={18} /> {t("power.shutdown")}
        </button>
      </div>
    </aside>
  );
}
