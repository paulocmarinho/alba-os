import { useEffect, useMemo, useState } from "react";
import { api, type Audio } from "../api";
import { longDate, useAlba } from "../context";
import { formatDate, useT } from "../i18n";
import { Slider, Switch } from "./ControlCenter";
import { Icon } from "./Icon";

/** Volume: click the sound icon in the bar. */
export function SoundPanel() {
  const t = useT();
  const [audio, setAudio] = useState<Audio | null>(null);
  useEffect(() => {
    api.audio().then(setAudio).catch(() => {});
  }, []);
  const change = (m: Partial<Audio>) => {
    setAudio((a) => (a ? { ...a, ...m } : a));
    api.setAudio(m).then(setAudio).catch(() => {});
  };
  return (
    <div className="floating-panel sound-panel" role="dialog" aria-label={t("sound.title")}>
      <div className="panel-header">
        <strong>{t("sound.title")}</strong>
        <Switch on={!!audio && !audio.muted} label={t("sound.on")} onChange={() => audio && change({ muted: !audio.muted })} />
      </div>
      {audio?.available ? (
        <>
          <Slider value={audio.muted ? 0 : audio.volume} label={t("sound.volume")} icon={audio.muted ? "mute" : "volume"} onChange={(v) => change({ volume: v, muted: false, beep: true })} />
          <small className="panel-note">
            {audio.has_device === false ? t("sound.noCard") : audio.muted ? t("bar.muted") : t("sound.level", { value: audio.volume })}
          </small>
        </>
      ) : (
        <small className="panel-note">{t("sound.noOutput")}</small>
      )}
    </div>
  );
}

/** The month calendar: click the date in the bar. */
export function CalendarPanel() {
  const t = useT();
  const { now } = useAlba();
  const [month, setMonth] = useState(() => new Date(now.getFullYear(), now.getMonth(), 1));
  const title = formatDate(month, { month: "long", year: "numeric" });
  // Weekday initials in the current language, starting on Sunday (4 Jan 1970 was a Sunday).
  const weekdays = Array.from({ length: 7 }, (_, i) => formatDate(new Date(1970, 0, 4 + i), { weekday: "narrow" }));
  const days = useMemo(() => {
    const start = new Date(month.getFullYear(), month.getMonth(), 1 - month.getDay());
    return Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  }, [month]);
  const isToday = (d: Date) => d.toDateString() === now.toDateString();
  const move = (n: number) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + n, 1));
  return (
    <div className="floating-panel calendar-panel" role="dialog" aria-label={t("bar.calendar")}>
      <div className="panel-header">
        <strong className="month">{title}</strong>
        <span className="cal-nav">
          <button aria-label={t("calendar.previous")} onClick={() => move(-1)}>
            <span className="mirrored">
              <Icon name="chevron" size={16} />
            </span>
          </button>
          <button className="cal-today" onClick={() => setMonth(new Date(now.getFullYear(), now.getMonth(), 1))}>
            {t("calendar.today")}
          </button>
          <button aria-label={t("calendar.next")} onClick={() => move(1)}>
            <Icon name="chevron" size={16} />
          </button>
        </span>
      </div>
      <div className="cal-grid">
        {weekdays.map((d, i) => (
          <span key={i} className="cal-week">
            {d}
          </span>
        ))}
        {days.map((d) => (
          <span key={d.toISOString()} className={`cal-day ${d.getMonth() !== month.getMonth() ? "outside" : ""} ${isToday(d) ? "today" : ""}`}>
            {d.getDate()}
          </span>
        ))}
      </div>
      <small className="panel-note">{longDate(now)}</small>
    </div>
  );
}
