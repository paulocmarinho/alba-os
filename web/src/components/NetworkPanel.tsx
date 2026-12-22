import { useEffect, useRef, useState } from "react";
import { type NetworkStatus, type WifiNetwork, network } from "../api";
import { onEvent } from "../bridge";
import { errorText, useT } from "../i18n";
import { Switch } from "./ControlCenter";
import { Icon } from "./Icon";

/** Signal strength in 3 bars (like the Mac's Wi-Fi icon). */
export function WifiSignal({ value }: { value: number }) {
  const t = useT();
  const level = value >= 67 ? 3 : value >= 34 ? 2 : 1;
  return (
    <svg className="wifi-signal" viewBox="0 0 24 24" width="18" height="18" aria-label={t("network.signal", { value })}>
      <path d="M3 8.5a14.4 14.4 0 0 1 18 0" className={level >= 3 ? "on" : ""} />
      <path d="M6.5 12a9.2 9.2 0 0 1 11 0" className={level >= 2 ? "on" : ""} />
      <path d="M10 15.5a4.3 4.3 0 0 1 4 0" className="on" />
      <circle cx="12" cy="19" r="1" className="dot" />
    </svg>
  );
}

const OFFLINE: NetworkStatus = { has_wifi: false, wifi_enabled: false, wifi: null, wired: null, online: false, addresses: [] };

/** Wi-Fi and cable: click the network icon in the bar. */
export function NetworkPanel() {
  const t = useT();
  const [status, setStatus] = useState<NetworkStatus | null>(null);
  const [networks, setNetworks] = useState<WifiNetwork[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [connecting, setConnecting] = useState<string | null>(null);
  const [error, setError] = useState("");
  const field = useRef<HTMLInputElement>(null);

  const scan = (rescan: boolean) => {
    setScanning(true);
    network
      .wifiNetworks(rescan)
      .then((r) => setNetworks(r.networks))
      .catch(() => setNetworks([]))
      .finally(() => setScanning(false));
  };

  useEffect(() => {
    network
      .status()
      .then((s) => {
        setStatus(s);
        if (s.has_wifi && s.wifi_enabled) {
          scan(false);
          scan(true);
        }
      })
      .catch(() => setStatus(OFFLINE));
    return onEvent((m) => m.type === "network" && m.network && setStatus(m.network));
  }, []);

  useEffect(() => {
    if (asking) setTimeout(() => field.current?.focus(), 30);
  }, [asking]);

  const toggleWifi = async () => {
    if (!status) return;
    const enabled = !status.wifi_enabled;
    setStatus({ ...status, wifi_enabled: enabled });
    try {
      setStatus(await network.wifi({ action: "enable", enabled }));
      if (enabled) setTimeout(() => scan(true), 1500);
      else setNetworks(null);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const connect = async (n: WifiNetwork, withPassword?: string) => {
    setError("");
    if (n.secured && !n.saved && withPassword === undefined) {
      setAsking(n.ssid);
      setPassword("");
      return;
    }
    setConnecting(n.ssid);
    try {
      setStatus(await network.wifi({ action: "connect", ssid: n.ssid, password: withPassword }));
      setAsking(null);
      setPassword("");
      scan(false);
    } catch (e) {
      setError(errorText(e));
      if (n.secured) setAsking(n.ssid);
    } finally {
      setConnecting(null);
    }
  };

  const disconnect = async () => {
    try {
      setStatus(await network.wifi({ action: "disconnect" }));
      scan(false);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const forget = async (ssid: string) => {
    try {
      setStatus(await network.wifi({ action: "forget", ssid }));
      scan(false);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const stateText = (n: WifiNetwork) =>
    connecting === n.ssid
      ? t("network.connecting")
      : n.active
        ? t("control.connected")
        : n.saved
          ? t("network.known")
          : n.secured
            ? t("network.secured")
            : t("network.open");

  return (
    <div className="floating-panel network-panel" role="dialog" aria-label={t("bar.network")}>
      <div className="panel-header">
        <strong>Wi-Fi</strong>
        {status?.has_wifi && <Switch on={status.wifi_enabled} label={t("network.wifiOn")} onChange={toggleWifi} />}
      </div>

      {status?.wired && (
        <div className="net-row connected">
          <span className="net-icon">
            <Icon name="ethernet" size={16} />
          </span>
          <span className="net-name">
            <strong>{t("network.cable")}</strong>
            <small>{t("control.connected")}</small>
          </span>
        </div>
      )}

      {status && !status.has_wifi && <p className="panel-note">{status.wired ? t("network.noWifiWired") : t("network.noConnection")}</p>}

      {status?.has_wifi && !status.wifi_enabled && <p className="panel-note">{t("network.wifiOff")}</p>}

      {status?.has_wifi && status.wifi_enabled && (
        <>
          <div className="net-title">
            <small>{t("network.networks")}</small>
            <button className={`net-refresh ${scanning ? "spinning" : ""}`} onClick={() => scan(true)} aria-label={t("network.scan")} title={t("network.scan")}>
              <Icon name="restart" size={13} />
            </button>
          </div>
          <div className="net-list">
            {networks === null && <p className="panel-note">{t("network.searching")}</p>}
            {networks?.length === 0 && !scanning && <p className="panel-note">{t("network.none")}</p>}
            {networks?.map((n) => (
              <div key={n.ssid} className={`net-item ${n.active ? "connected" : ""}`}>
                <button className="net-row" onClick={() => (n.active ? undefined : connect(n))} disabled={!!connecting}>
                  <span className="net-icon">
                    <WifiSignal value={n.signal} />
                  </span>
                  <span className="net-name">
                    <strong>{n.ssid}</strong>
                    <small>{stateText(n)}</small>
                  </span>
                  {n.secured && <Icon name="lock" size={13} />}
                </button>
                {n.active && (
                  <div className="net-actions">
                    <button onClick={disconnect}>{t("network.disconnect")}</button>
                    <button onClick={() => forget(n.ssid)}>{t("network.forget")}</button>
                  </div>
                )}
                {asking === n.ssid && !n.active && (
                  <form
                    className="net-password"
                    onSubmit={(e) => {
                      e.preventDefault();
                      connect(n, password);
                    }}
                  >
                    <input
                      ref={field}
                      type="password"
                      placeholder={t("network.password")}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="off"
                      aria-label={t("network.passwordFor", { name: n.ssid })}
                    />
                    <button type="submit" disabled={password.length < 8 || !!connecting}>
                      {t("network.connect")}
                    </button>
                  </form>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      {error && <p className="net-error">{error}</p>}
    </div>
  );
}
