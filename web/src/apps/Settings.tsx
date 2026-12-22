import { useEffect, useState } from "react";
import { api, type Audio, files, network, type NetworkStatus } from "../api";
import { useAlba } from "../context";
import { wallpaperCredit, wallpaperPhoto, WALLPAPERS } from "../wallpapers";
import { phaseOfDay } from "../daylight";
import { formatSize, LANGUAGE_NAMES, type Language, type MessageKey, tMaybe, useT } from "../i18n";
import { Slider, Switch } from "../components/ControlCenter";
import { Icon, type IconName } from "../components/Icon";
import { SettingsAccounts } from "./SettingsAccounts";
import { SettingsApps, UpdateEverything } from "./SettingsApps";

export type SettingsSection = "appearance" | "apps" | "accounts" | "network" | "sound" | "language" | "about";

const SECTIONS: { id: SettingsSection; name: MessageKey; icon: IconName }[] = [
  { id: "appearance", name: "settings.appearance", icon: "palette" },
  { id: "apps", name: "settings.apps", icon: "grid" },
  { id: "accounts", name: "settings.accounts", icon: "user" },
  { id: "network", name: "settings.network", icon: "wifi" },
  { id: "sound", name: "settings.sound", icon: "volume" },
  { id: "language", name: "settings.language", icon: "globe" },
  { id: "about", name: "settings.about", icon: "info" },
];

const SCALES: { value: number; name: MessageKey }[] = [
  { value: 1, name: "settings.scaleCompact" },
  { value: 1.25, name: "settings.scaleDefault" },
  { value: 1.5, name: "settings.scaleLarge" },
];

const ACCENTS: { color: string; name: MessageKey }[] = [
  { color: "#e0662f", name: "accent.sunset" },
  { color: "#5b6ee1", name: "accent.indigo" },
  { color: "#3f8fe0", name: "accent.blue" },
  { color: "#8a64d6", name: "accent.lavender" },
  { color: "#d0608f", name: "accent.pink" },
  { color: "#2f9c8f", name: "accent.teal" },
  { color: "#d9823b", name: "accent.amber" },
  { color: "#5d6678", name: "accent.graphite" },
];

function isSection(s: unknown): s is SettingsSection {
  return SECTIONS.some((x) => x.id === s);
}

export function Settings({ section: requested, nonce, app }: { section?: string; nonce?: number; app?: string }) {
  const t = useT();
  const { settings, changeSettings, system, prompt, now } = useAlba();
  const phase = phaseOfDay(now);
  const [section, setSection] = useState<SettingsSection>(isSection(requested) ? requested : "appearance");
  // Already open and asked again for another section (e.g. "About This Computer"): go there.
  useEffect(() => {
    if (isSection(requested)) setSection(requested);
  }, [requested, nonce]);
  const [net, setNet] = useState<NetworkStatus | null>(null);
  const [audio, setAudio] = useState<Audio | null>(null);
  const [keyboards, setKeyboards] = useState<string[]>([]);
  const [languages, setLanguages] = useState<Language[]>(["pt-BR", "en"]);
  // What the session started with: keyboard layout and language changes apply at the next login.
  const [atLogin, setAtLogin] = useState({ keyboard: settings.keyboard, language: settings.language });

  useEffect(() => {
    network.status().then(setNet).catch(() => {});
    api.audio().then(setAudio).catch(() => {});
    api
      .settings()
      .then((r) => {
        setKeyboards(r.keyboards);
        setLanguages(r.languages);
        setAtLogin({ keyboard: r.settings.keyboard, language: r.settings.language });
      })
      .catch(() => {});
  }, []);

  async function chooseImage() {
    const pictures = await files
      .places()
      .then((r) => r.places.find((p) => p.id === "pictures")?.path.replace(system.home, "~"))
      .catch(() => undefined);
    const path = await prompt({
      title: t("settings.useYourImage"),
      text: t("settings.useYourImageHint"),
      value: settings.wallpaper_file || `${pictures || "~"}/`,
      ok: t("settings.use"),
    });
    if (path) await changeSettings({ wallpaper: "custom", wallpaper_file: path.trim(), wallpaper_chosen: true });
  }

  const duration = (seconds: number) => {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return h ? t("settings.hoursMinutes", { h, m }) : t("settings.minutes", { m });
  };

  const credit = wallpaperCredit(settings);
  const photo = wallpaperPhoto(settings);

  return (
    <div className="app-settings">
      <nav className="settings-sidebar" aria-label={t("settings.sections")}>
        {SECTIONS.map((s) => (
          <button key={s.id} className={section === s.id ? "active" : ""} onClick={() => setSection(s.id)}>
            <span className="settings-icon">
              <Icon name={s.icon} size={17} />
            </span>
            {t(s.name)}
          </button>
        ))}
      </nav>

      <div className="settings-body">
        {section === "apps" && <SettingsApps initialQuery={app} />}
        {section === "accounts" && <SettingsAccounts />}
        {section === "appearance" && (
          <>
            <h2>{t("settings.appearance")}</h2>
            <div className="settings-live" style={photo ? { backgroundImage: `url(${photo})` } : undefined}>
              <span className="live-bar" />
              <span className="live-text">
                <small>{settings.daylight_glass === false ? t("settings.neutralGlass") : t("settings.nowPhase", { phase: t(`phase.${phase}`) })}</small>
                <strong>{t(`wallpaper.${settings.wallpaper}`)}</strong>
              </span>
              <span className="live-dock">
                <i />
                <i />
                <i />
                <i />
              </span>
            </div>
            <h3>{t("settings.wallpaper")}</h3>
            <div className="setting-group wallpapers">
              {WALLPAPERS.map((w) => (
                <button
                  key={w.id}
                  className={`wallpaper-option ${settings.wallpaper === w.id ? "chosen" : ""}`}
                  onClick={() => changeSettings({ wallpaper: w.id, wallpaper_chosen: true, accent: w.accent })}
                >
                  <span className={`wallpaper-preview wallpaper-${w.id}`} style={w.thumbnail ? { backgroundImage: `url(${w.thumbnail})` } : undefined} />
                  {t(`wallpaper.${w.id}`)}
                </button>
              ))}
              <button className={`wallpaper-option ${settings.wallpaper === "custom" ? "chosen" : ""}`} onClick={chooseImage}>
                <span
                  className="wallpaper-preview wallpaper-custom"
                  style={settings.wallpaper === "custom" && settings.wallpaper_file ? { backgroundImage: `url(${files.url(settings.wallpaper_file)})` } : undefined}
                >
                  {settings.wallpaper !== "custom" && <Icon name="image" size={22} />}
                </span>
                {t("settings.yourImage")}
              </button>
            </div>
            {credit && (
              <div className="setting-group wallpaper-credit">
                <span className="credit-icon">
                  <Icon name="camera" size={18} />
                </span>
                <span className="credit-text">
                  <strong>{t("settings.photoBy", { author: credit.author })}</strong>
                  <small>
                    {credit.place} · {credit.source}
                  </small>
                </span>
                <a className="credit-link" href={credit.profile} target="_blank" rel="noreferrer">
                  {t("settings.morePhotos")}
                </a>
                {credit.donate && (
                  <a className="credit-support" href={credit.donate} target="_blank" rel="noreferrer">
                    <Icon name="heart" size={14} /> {t("settings.supportPhotographer")}
                  </a>
                )}
              </div>
            )}
            <h3>{t("settings.theme")}</h3>
            <div className="setting-group">
              <div className="theme-options">
                {(["light", "dark"] as const).map((theme) => (
                  <button key={theme} className={`theme-option ${settings.theme === theme ? "chosen" : ""}`} onClick={() => changeSettings({ theme })}>
                    <span className={`theme-preview ${theme === "dark" ? "theme-dark" : "theme-light"}`}>
                      <i />
                      <i />
                    </span>
                    {theme === "light" ? t("settings.light") : t("settings.dark")}
                  </button>
                ))}
              </div>
            </div>
            <h3>{t("settings.glass")}</h3>
            <div className="setting-group">
              <div className="setting-row">
                <span>
                  <Icon name="sun" /> {t("settings.followTime")}
                </span>
                <Switch
                  label={t("settings.glassFollowsTime")}
                  on={settings.daylight_glass !== false}
                  onChange={() => changeSettings({ daylight_glass: settings.daylight_glass === false })}
                />
              </div>
              <p className="hint">
                {t("settings.glassHint")}{" "}
                {settings.daylight_glass !== false && (
                  <span className="current-phase">
                    <i /> {t("settings.nowPhase", { phase: t(`phase.${phase}`).toLowerCase() })}
                  </span>
                )}
              </p>
            </div>
            <h3>{t("settings.accentColor")}</h3>
            <div className="setting-group highlights">
              <button
                className={`color-swatch auto ${settings.accent_auto ? "chosen" : ""}`}
                aria-label={t("settings.accentAuto")}
                title={t("settings.accentAuto")}
                onClick={() => changeSettings({ accent_auto: true })}
              >
                {settings.accent_auto && <Icon name="check" size={16} />}
              </button>
              {ACCENTS.map((a) => (
                <button
                  key={a.color}
                  className={`color-swatch ${!settings.accent_auto && settings.accent === a.color ? "chosen" : ""}`}
                  style={{ background: a.color }}
                  aria-label={t(a.name)}
                  title={t(a.name)}
                  onClick={() => changeSettings({ accent: a.color, accent_auto: false })}
                >
                  {!settings.accent_auto && settings.accent === a.color && <Icon name="check" size={16} />}
                </button>
              ))}
            </div>
            <h3>{t("settings.interfaceSize")}</h3>
            <div className="setting-group scales">
              {SCALES.map((s) => (
                <button key={s.value} className={`scale-option ${settings.scale === s.value ? "chosen" : ""}`} onClick={() => settings.scale !== s.value && changeSettings({ scale: s.value })}>
                  <span className="scale-preview" style={{ fontSize: `${12 * s.value}px` }}>
                    Aa
                  </span>
                  <strong>{t(s.name)}</strong>
                  <small>{Math.round(s.value * 100)}%</small>
                </button>
              ))}
            </div>
            <div className="setting-row">
              <span>
                <Icon name="moon" /> {t("control.darkMode")}
              </span>
              <Switch label={t("control.darkMode")} on={settings.theme === "dark"} onChange={() => changeSettings({ theme: settings.theme === "dark" ? "light" : "dark" })} />
            </div>
          </>
        )}

        {section === "network" && (
          <>
            <h2>{t("settings.network")}</h2>
            <div className="settings-live net-live">
              <span className={`net-live-icon ${net?.online ? "" : "off"}`}>
                <Icon name={net?.wired && !net.wifi ? "ethernet" : "wifi"} size={22} />
              </span>
              <span className="live-text">
                <small>{net?.online ? (net.wired && !net.wifi ? t("bar.wired") : t("control.connected")) : t("settings.network")}</small>
                <strong>{net ? (net.online ? net.wifi?.name || net.wired?.name || t("settings.internet") : t("bar.offline")) : t("control.checking")}</strong>
              </span>
            </div>
            <div className="setting-group">
              <div className="setting-row">
                <span>
                  <Icon name="globe" /> {t("settings.internet")}
                </span>
                <strong className={net?.online ? "ok" : ""}>{net ? (net.online ? t("control.connected") : t("bar.offline")) : t("control.checking")}</strong>
              </div>
              {net?.wifi && (
                <div className="setting-row">
                  <span>
                    <Icon name="wifi" /> {net.wifi.name}
                  </span>
                  <small>Wi‑Fi{net.wifi.signal !== null ? ` · ${t("network.signal", { value: net.wifi.signal })}` : ""}</small>
                </div>
              )}
              {net?.wired && (
                <div className="setting-row">
                  <span>
                    <Icon name="ethernet" /> {net.wired.name || net.wired.device}
                  </span>
                  <small>{t("settings.cable")}</small>
                </div>
              )}
              {net?.addresses.length ? (
                <div className="setting-row">
                  <span>
                    <Icon name="info" /> {t("settings.ipAddress")}
                  </span>
                  <strong>{net.addresses.join(", ")}</strong>
                </div>
              ) : null}
            </div>
            <p className="hint">{t("settings.networkHint")}</p>
          </>
        )}

        {section === "sound" && (
          <>
            <h2>{t("settings.sound")}</h2>
            {audio && !audio.available ? (
              <p className="hint">{t("sound.noOutput")}</p>
            ) : (
              <div className="setting-group">
                <div className="control-slider-card">
                  <label>
                    {t("sound.volume")} · {audio?.volume ?? 0}%
                  </label>
                  <Slider
                    icon="volume"
                    label={t("sound.volume")}
                    value={audio?.volume ?? 0}
                    onChange={(v) => {
                      setAudio((a) => (a ? { ...a, volume: v } : a));
                      api.setAudio({ volume: v }).then(setAudio).catch(() => {});
                    }}
                  />
                </div>
                <div className="setting-row">
                  <span>
                    <Icon name="volume" /> {t("bar.muted")}
                  </span>
                  <Switch label={t("bar.muted")} on={!!audio?.muted} onChange={() => api.setAudio({ muted: !audio?.muted }).then(setAudio)} />
                </div>
                {audio?.has_device === false && <p className="hint">{t("sound.noCard")}</p>}
              </div>
            )}
          </>
        )}

        {section === "language" && (
          <>
            <h2>{t("settings.language")}</h2>
            <div className="setting-group">
              {languages.map((l) => (
                <button type="button" role="radio" aria-checked={settings.language === l} key={l} className={`option-list ${settings.language === l ? "chosen" : ""}`} onClick={() => changeSettings({ language: l })}>
                  <Icon name="globe" size={18} />
                  <span>{LANGUAGE_NAMES[l]}</span>
                  {settings.language === l && <Icon name="check" size={17} />}
                </button>
              ))}
            </div>
            <p className={`hint ${settings.language !== atLogin.language ? "highlight" : ""}`}>
              {settings.language !== atLogin.language ? t("settings.languageNextLogin") : t("settings.languageHint")}
            </p>
            <h3>{t("settings.keyboard")}</h3>
            <div className="setting-group">
              {keyboards.map((k) => (
                <button type="button" role="radio" aria-checked={settings.keyboard === k} key={k} className={`option-list ${settings.keyboard === k ? "chosen" : ""}`} onClick={() => changeSettings({ keyboard: k })}>
                  <Icon name="keyboard" size={18} />
                  <span>{tMaybe(`keyboard.${k}`) || k}</span>
                  {settings.keyboard === k && <Icon name="check" size={17} />}
                </button>
              ))}
            </div>
            {settings.keyboard !== atLogin.keyboard && <p className="hint highlight">{t("settings.keyboardNextLogin")}</p>}
            <label className="field">
              <span>{t("settings.testKeyboard")}</span>
              <input placeholder={t("settings.testKeyboardPlaceholder")} />
            </label>
            <h3>{t("settings.clock")}</h3>
            <div className="setting-group">
              <div className="setting-row">
                <span>
                  <Icon name="clock" /> {t("settings.clock24h")}
                </span>
                <Switch label={t("settings.clock24h")} on={settings.clock_24h} onChange={() => changeSettings({ clock_24h: !settings.clock_24h })} />
              </div>
            </div>
          </>
        )}

        {section === "about" && (
          <>
            <div className="settings-hero">
              <Icon name="logo" size={54} />
              <div>
                <h2>Alba OS</h2>
                <p>{t("settings.tagline", { version: system.version })}</p>
              </div>
            </div>
            {!system.live && <UpdateEverything />}
            <div className="setting-group">
              {[
                [t("installer.computer"), system.hostname],
                [t("settings.user"), `${system.full_name} (${system.user})`],
                [t("monitor.cpu"), t("settings.cpuCores", { cpu: system.cpu, count: system.cores })],
                [t("monitor.memory"), t("settings.usedOf", { used: formatSize(system.memory_used), total: formatSize(system.memory_total) })],
                [t("files.storage"), t("settings.usedOf", { used: formatSize(system.disk_used), total: formatSize(system.disk_total) })],
                ["Kernel", `Linux ${system.kernel}`],
                [t("settings.uptime"), duration(system.uptime_seconds)],
              ].map(([k, v]) => (
                <div className="setting-row" key={k}>
                  <span>{k}</span>
                  <strong>{v}</strong>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
