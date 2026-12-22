import { createContext, useContext } from "react";
import type { Settings, SystemInfo } from "./api";
import type { IconName } from "./components/Icon";
import type { NowPlaying } from "./apps/Music";
import { formatDate, t } from "./i18n";

export type AppId = "files" | "terminal" | "notes" | "settings" | "viewer" | "installer" | "music" | "store" | "monitor";

export const APPS: Record<
  AppId,
  { icon: IconName; className: string; width: number; height: number; single: boolean; frameless?: boolean }
> = {
  files: { icon: "folder", className: "files", width: 980, height: 640, single: false },
  terminal: { icon: "terminal", className: "terminal", width: 780, height: 480, single: false },
  notes: { icon: "note", className: "notes", width: 760, height: 540, single: false },
  settings: { icon: "settings", className: "settings", width: 880, height: 600, single: true },
  viewer: { icon: "image", className: "viewer", width: 820, height: 600, single: false },
  music: { icon: "music", className: "music", width: 1120, height: 720, single: true, frameless: true },
  monitor: { icon: "activity", className: "monitor", width: 980, height: 660, single: true },
  store: { icon: "store", className: "store", width: 1100, height: 720, single: true },
  installer: { icon: "install", className: "install", width: 900, height: 640, single: true },
};

export const isAppId = (id: unknown): id is AppId => typeof id === "string" && id in APPS;

/** An app's name in the current language. */
export function appName(id: string): string {
  return isAppId(id) ? t(`app.${id}`) : id;
}

export type Window = {
  id: number;
  app: AppId;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  minimized: boolean;
  maximized: boolean;
  z: number;
  props: Record<string, any>;
};

export type PowerAction = "shutdown" | "restart" | "logout";

export type AlbaContext = {
  system: SystemInfo;
  settings: Settings;
  now: Date;
  changeSettings: (changes: Partial<Settings>) => Promise<void>;
  open: (app: AppId, props?: Record<string, any>) => void;
  close: (id: number) => void;
  renameWindow: (id: number, title: string) => void;
  toast: (text: string) => void;
  confirm: (options: { title: string; text?: string; ok?: string; danger?: boolean }) => Promise<boolean>;
  prompt: (options: { title: string; text?: string; value?: string; ok?: string; password?: boolean; danger?: boolean }) => Promise<string | null>;
  lock: () => void;
  nowPlaying: NowPlaying | null;
  setNowPlaying: (n: NowPlaying | null) => void;
  power: (action: PowerAction) => void;
};

export const AlbaCtx = createContext<AlbaContext | null>(null);

export function useAlba() {
  const c = useContext(AlbaCtx);
  if (!c) throw new Error("Alba context missing");
  return c;
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function longDate(d: Date) {
  return formatDate(d, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

export function dateWithoutYear(d: Date) {
  return capitalize(formatDate(d, { weekday: "long", day: "numeric", month: "long" }));
}

export function clockTime(d: Date, h24 = true) {
  return formatDate(d, { hour: "2-digit", minute: "2-digit", hour12: !h24 });
}

export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "A";
}

/** Pinned dock items before the user changes anything (same as DEFAULT_DOCK in the shell). */
export const DEFAULT_DOCK = ["files", "music", "firefox.desktop", "terminal", "notes", "store", "settings"];

export function dockItems(settings: Settings | null | undefined): string[] {
  return Array.isArray(settings?.dock) ? settings!.dock! : DEFAULT_DOCK;
}
