import { useEffect, useState } from "react";
import { type Notification, type NotificationState, notifications } from "../api";
import { onEvent, toShell } from "../bridge";
import { appName } from "../context";
import { formatDate, t, tMaybe, useT } from "../i18n";
import { Switch } from "./ControlCenter";
import { Icon } from "./Icon";

export function openNotification(n: Notification) {
  if (n.open?.desktop) toShell({ type: "launch", desktop: n.open.desktop });
  else if (n.open?.app) toShell({ type: "open", app: n.open.app, props: n.open.props || {} });
}

export function timeAgo(seconds: number, now = Date.now() / 1000) {
  const d = Math.max(0, now - seconds);
  if (d < 60) return t("time.now");
  if (d < 3600) return t("time.minutesAgo", { count: Math.floor(d / 60) });
  if (d < 86400) return t("time.hoursAgo", { count: Math.floor(d / 3600) });
  return formatDate(seconds * 1000, { day: "numeric", month: "short" });
}

/** Title and text of a notification: Alba's own come as an i18n key, other programs' as text. */
export function notificationText(n: Notification) {
  const params = n.params || undefined;
  return {
    app: n.key ? tMaybe(`notify.app.${n.app}`) || appName(n.app) : n.app || "Alba",
    title: (n.key && tMaybe(`notify.${n.key}.title`, params)) || n.title,
    text: (n.key && tMaybe(`notify.${n.key}.text`, params)) || n.text,
  };
}

/** One notification card (in the notification center and in the toast in the corner). */
export function NotificationCard({ n, onClose, onOpen }: { n: Notification; onClose?: () => void; onOpen?: () => void }) {
  const t = useT();
  const clickable = !!n.open;
  const { app, title, text } = notificationText(n);
  return (
    <div
      className={`notification ${clickable ? "clickable" : ""} ${n.read ? "" : "new"}`}
      role={clickable ? "button" : undefined}
      tabIndex={clickable ? 0 : undefined}
      onClick={() => {
        if (!clickable) return;
        openNotification(n);
        onOpen?.();
      }}
    >
      <div className="notification-header">
        <span className="notification-app">{app}</span>
        <span className="notification-time">{timeAgo(n.time)}</span>
        {onClose && (
          <button
            className="notification-close"
            aria-label={t("notifications.delete")}
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
          >
            <Icon name="close" size={12} />
          </button>
        )}
      </div>
      {title && <strong>{title}</strong>}
      {text && <p>{text}</p>}
    </div>
  );
}

/** Notification center: shows when clicking the date, above the calendar. */
export function NotificationCenter({ close }: { close: () => void }) {
  const t = useT();
  const [state, setState] = useState<NotificationState | null>(null);

  useEffect(() => {
    notifications
      .list()
      .then((s) => {
        setState(s);
        if (s.unread) notifications.markRead().catch(() => {});
      })
      .catch(() => {});
    return onEvent((m) => {
      if (m.type === "notifications") setState({ items: m.items, do_not_disturb: m.do_not_disturb, unread: m.unread });
      if (m.type === "notification" && m.notification)
        setState((s) => (s ? { ...s, items: [m.notification, ...s.items.filter((x) => x.id !== m.notification.id)] } : s));
    });
  }, []);

  const remove = (id?: number) => {
    setState((s) => (s ? { ...s, items: id === undefined ? [] : s.items.filter((n) => n.id !== id) } : s));
    notifications.remove(id).catch(() => {});
  };
  const toggleDoNotDisturb = () => {
    if (!state) return;
    setState({ ...state, do_not_disturb: !state.do_not_disturb });
    notifications.doNotDisturb(!state.do_not_disturb).then(setState).catch(() => {});
  };

  return (
    <div className="floating-panel notification-center" role="region" aria-label={t("notifications.title")}>
      <div className="panel-header">
        <strong>{t("notifications.title")}</strong>
        {!!state?.items.length && (
          <button className="clear-link" onClick={() => remove()}>
            {t("notifications.clear")}
          </button>
        )}
      </div>
      <div className="notification-list">
        {state && state.items.length === 0 && (
          <p className="notifications-empty">
            <Icon name="bell" size={22} />
            {t("notifications.none")}
          </p>
        )}
        {state?.items.map((n) => <NotificationCard key={n.id} n={n} onClose={() => remove(n.id)} onOpen={close} />)}
      </div>
      <div className="do-not-disturb">
        <Icon name="moon" size={16} />
        <span>
          <strong>{t("notifications.doNotDisturb")}</strong>
          <small>{state?.do_not_disturb ? t("notifications.doNotDisturbOn") : t("common.off")}</small>
        </span>
        <Switch on={!!state?.do_not_disturb} label={t("notifications.doNotDisturb")} onChange={toggleDoNotDisturb} />
      </div>
    </div>
  );
}
