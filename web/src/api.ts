// Client for Alba's system server (127.0.0.1, authenticated by a session cookie/token).
// Errors come back as {"error": {"code", "message", "params"}}: ApiError carries the code, and
// errorText() (i18n) turns it into text in the user's language.
import type { Language } from "./i18n";

// ---------------------------------------------------------------- system and settings
export type SystemInfo = {
  user: string;
  full_name: string;
  hostname: string;
  os_name: string;
  version: string;
  kernel: string;
  cpu: string;
  cores: number;
  memory_total: number;
  memory_used: number;
  disk_total: number;
  disk_used: number;
  uptime_seconds: number;
  live: boolean;
  home: string;
  commit: string;
};

export type Wallpaper = "rio" | "mountains" | "alba" | "custom";

export type Settings = {
  language: Language;
  theme: "light" | "dark";
  accent: string;
  /** The accent colour follows the time of day. */
  accent_auto: boolean;
  /** The glass (bar, dock, panels, title bars) is tinted by the time of day. */
  daylight_glass: boolean;
  wallpaper: Wallpaper;
  wallpaper_file: string;
  wallpaper_chosen: boolean;
  keyboard: string;
  clock_24h: boolean;
  scale: number;
  /** Pinned dock items in order (null = Alba's default list). */
  dock: string[] | null;
  /** Place of each desktop icon: file name → [column from the right, row]. */
  desktop_positions: Record<string, [number, number]>;
};

// ---------------------------------------------------------------- files
export type FileKind = "folder" | "image" | "video" | "audio" | "archive" | "text" | "pdf" | "file";

export type FileItem = {
  name: string;
  path: string;
  type: "folder" | "file";
  kind: FileKind;
  size?: number;
  modified?: number;
  /** Trash only: where the item came from. */
  original?: string;
};

export type Folder = { path: string; parent: string | null; items: FileItem[]; writable: boolean };
/** A sidebar place. `name` is null for "home" and "computer" (the interface names them). */
export type Place = { id: string; name: string | null; path: string; icon: string };
export type Drive = { device: string; label: string | null; size: number; mountpoint: string | null };
export type FoundFile = { path: string; name: string; folder: boolean; location: string };

export type DesktopItem = {
  name: string;
  path: string;
  type: "folder" | "file" | "app";
  kind: FileKind;
  shortcut: boolean;
  size: number;
  alba_app?: string | null;
  icon?: string;
};

// ---------------------------------------------------------------- network, sound, notifications
export type NetworkStatus = {
  has_wifi: boolean;
  wifi_enabled: boolean;
  wifi: { name: string; signal: number | null } | null;
  wired: { name: string; device: string } | null;
  online: boolean;
  addresses: string[];
};
export type WifiNetwork = { ssid: string; signal: number; secured: boolean; enterprise: boolean; active: boolean; saved?: boolean };
export type Audio = { available: boolean; volume: number; muted: boolean; has_device?: boolean; beep?: boolean };

export type OpenTarget = { app?: string; props?: Record<string, unknown>; desktop?: string } | null;
export type Notification = {
  id: number;
  app: string;
  title: string;
  text: string;
  /** i18n key for notifications that come from Alba itself (title and text are then empty). */
  key: string | null;
  params: Record<string, string | number> | null;
  open: OpenTarget;
  time: number;
  read: boolean;
};
export type NotificationState = { items: Notification[]; do_not_disturb: boolean; unread: number };

// ---------------------------------------------------------------- accounts, store, apps, updates
export type Account = { login: string; name: string; admin: boolean; me: boolean; autologin: boolean };
export type AccountAction = {
  action: "create" | "password" | "name" | "admin" | "remove" | "autologin" | "greeter";
  login: string;
  current_password: string;
  new_password?: string;
  name?: string;
  admin?: boolean;
  delete_files?: boolean;
  enabled?: boolean;
};

export type StoreApp = { id: string; name: string; summary: string; icon: string | null; installed?: boolean };
export type StoreDetails = StoreApp & {
  description: string;
  screenshots: string[];
  developer: string;
  version: string;
  license: string;
  website?: string;
  verified: boolean;
  download_size?: number | null;
  installed_size?: number | null;
};
export type StoreSectionId = "music_video" | "chat_browse" | "games" | "work" | "create";
export type Storefront = { featured: StoreApp; sections: { id: StoreSectionId; apps: StoreApp[] }[] };
export type StoreTaskStep = "preparing" | "downloading" | "installing" | "updating" | "removing";
export type StoreTask = {
  action: "install" | "remove" | "update";
  progress: number;
  state: "running" | "done" | "error";
  step: StoreTaskStep | "error";
  name: string;
  error?: string;
};
export type StoreInstalled = { id: string; name: string; version: string; size: string };

export type InstalledApp = {
  id: string;
  desktop: string;
  name: string;
  icon: string;
  source: "system" | "store";
  package: string | null;
  version: string;
  size: number;
  protected: boolean;
  protected_reason: "part_of_alba" | "not_from_package" | null;
};
export type DefaultAppCategory = "browser" | "video" | "pdf" | "email";
export type DefaultApp = { current: string | null; options: { desktop: string; name: string; icon: string }[] };
export type AutostartApp = { id: string; name?: string; alba_app?: string; icon?: string; enabled: boolean };

export type BuildInfo = { version: string; commit: string; date: number; build?: number; sleeve?: { version: string; commit: string } };
export type UpdateInfo = { current: BuildInfo; latest: BuildInfo | null; available: boolean; live: boolean; error?: string };
export type AllUpdates = {
  alba: UpdateInfo;
  system?: { pending: number | null; packages: string[]; kernel?: boolean; error?: string };
  store?: { pending: number; apps: string[] };
  reboot_required?: boolean;
};
export type UpdatePart = "alba" | "system" | "store";

// ---------------------------------------------------------------- activity monitor
export type MonitorApp = {
  pid: number;
  pids: number[];
  name: string | null;
  alba_app: string | null;
  component: string | null;
  icon: string;
  desktop: string | null;
  processes: number;
  cpu: number;
  memory: number;
  protected: boolean;
};
export type MonitorSample = {
  cpu: { total: number; cores: number[]; load: number[] };
  memory: { total: number; used: number; cache: number; swap_total: number; swap_used: number };
  disk: { read: number; write: number };
  network: { received: number; sent: number };
  apps: MonitorApp[];
  system: MonitorApp[];
  process_count: number;
  user: string;
};

// ---------------------------------------------------------------- installer
export type InstallDisk = { path: string; size: number; model: string; removable: boolean };
export type InstallOptions = { timezones: string[]; default_timezone: string; keyboards: string[]; languages: Language[] };

// ---------------------------------------------------------------- transport
export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly params: Record<string, string | number> = {},
    readonly status = 0,
  ) {
    super(code);
  }
}

async function request<T>(method: "GET" | "POST", route: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(route, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("offline");
  }
  let data: any = {};
  try {
    data = await response.json();
  } catch {
    // empty response
  }
  if (!response.ok) {
    const error = data?.error;
    throw new ApiError(error?.code || "generic", error?.params || {}, response.status);
  }
  return data as T;
}

const get = <T>(route: string) => request<T>("GET", route);
const post = <T = { ok: boolean }>(route: string, body: unknown = {}) => request<T>("POST", route, body);
const enc = encodeURIComponent;

export const api = {
  system: () => get<SystemInfo>("/api/system"),
  settings: () => get<{ settings: Settings; keyboards: string[]; languages: Language[] }>("/api/settings"),
  saveSettings: (changes: Partial<Settings>) => post<{ settings: Settings }>("/api/settings", changes),
  authenticate: (password: string) => post<{ ok: boolean }>("/api/auth", { password }),
  audio: () => get<Audio>("/api/audio"),
  setAudio: (changes: Partial<Audio>) => post<Audio>("/api/audio", changes),
  power: (action: "shutdown" | "restart" | "logout") => post("/api/power", { action }),
  reload: (afterUpdate = false) => post("/api/reload", { after_update: afterUpdate }),
  checkUpdate: () => get<UpdateInfo>("/api/update"),
  installUpdate: () => post<{ ok: boolean; current: BuildInfo }>("/api/update", { parts: ["alba"] }),
};

export const files = {
  places: () => get<{ places: Place[] }>("/api/places"),
  list: (path: string, hidden = false) => get<Folder>(`/api/files?path=${enc(path)}${hidden ? "&hidden=1" : ""}`),
  readText: (path: string) => get<{ path: string; content: string; writable: boolean }>(`/api/text?path=${enc(path)}`),
  writeText: (path: string, content: string) => post<{ ok: boolean; path: string }>("/api/text", { path, content }),
  newFolder: (parent: string, name: string) => post<{ path: string }>("/api/folder", { parent, name }),
  newFile: (parent: string, name: string) => post<{ path: string }>("/api/file/new", { parent, name }),
  rename: (path: string, name: string) => post<{ path: string }>("/api/rename", { path, name }),
  paste: (items: string[], target: string, action: "copy" | "move") => post<{ items: string[] }>("/api/paste", { items, target, action }),
  open: (path: string) => post("/api/open", { path }),
  url: (path: string) => `/api/file?path=${enc(path)}`,
  search: (q: string) => get<{ files: FoundFile[] }>(`/api/search/files?q=${enc(q)}`),
  drives: () => get<{ drives: Drive[] }>("/api/drives"),
  mount: (device: string) => post<{ path: string | null }>("/api/drive", { device, action: "mount" }),
  eject: (device: string) => post("/api/drive", { device, action: "eject" }),
};

export const trash = {
  list: () => get<{ items: FileItem[] }>("/api/trash"),
  add: (path: string) => post("/api/trash", { path }),
  restore: (path: string) => post<{ path: string }>("/api/trash/restore", { path }),
  empty: () => post("/api/trash/empty"),
};

export const desktop = {
  list: () => get<{ path: string; items: DesktopItem[] }>("/api/desktop"),
  shortcut: (target: { path?: string; desktop?: string; alba_app?: string }) => post<{ path: string }>("/api/desktop/shortcut", target),
};

export const network = {
  status: () => get<NetworkStatus>("/api/network"),
  wifiNetworks: (rescan = false) => get<{ networks: WifiNetwork[] }>(`/api/network/wifi${rescan ? "?rescan=1" : ""}`),
  wifi: (
    body:
      | { action: "enable"; enabled: boolean }
      | { action: "connect"; ssid: string; password?: string }
      | { action: "disconnect" }
      | { action: "forget"; ssid: string },
  ) => post<NetworkStatus>("/api/network/wifi", body),
};

export const notifications = {
  list: () => get<NotificationState>("/api/notifications"),
  markRead: () => post<NotificationState>("/api/notifications/action", { action: "mark_read" }),
  remove: (id?: number) => post<NotificationState>("/api/notifications/action", { action: "delete", id }),
  doNotDisturb: (enabled: boolean) => post<NotificationState>("/api/notifications/action", { action: "do_not_disturb", enabled }),
};

export const accounts = {
  list: () => get<{ accounts: Account[]; is_admin: boolean; greeter_enabled: boolean; greeter_requested: boolean }>("/api/accounts"),
  act: (body: AccountAction) => post("/api/accounts", body),
};

export const monitor = {
  sample: () => get<MonitorSample>("/api/monitor"),
  end: (pids: number[], force = false) => post<{ ended: number }>("/api/monitor/end", { pids, force }),
  iconUrl: (name: string) => `/api/icon?name=${enc(name)}`,
};

export const apps = {
  list: () => get<{ apps: InstalledApp[]; tasks: Record<string, StoreTask> }>("/api/apps"),
  uninstall: (a: InstalledApp, password?: string) => post("/api/apps/uninstall", { source: a.source, package: a.package, name: a.name, password }),
  defaults: () => get<Record<DefaultAppCategory, DefaultApp>>("/api/apps/defaults"),
  setDefault: (category: DefaultAppCategory, desktopId: string) =>
    post<Record<DefaultAppCategory, DefaultApp>>("/api/apps/defaults", { category, desktop: desktopId }),
  autostart: () => get<{ apps: AutostartApp[] }>("/api/apps/autostart"),
  setAutostart: (id: string, enabled: boolean) => post<{ apps: AutostartApp[] }>("/api/apps/autostart", { id, enabled }),
  updates: (force = false) => get<AllUpdates>(`/api/update/all${force ? "?force=1" : ""}`),
  update: (parts: UpdatePart[]) =>
    post<{ ok: boolean; alba: boolean; system: boolean; store: boolean; reboot: boolean }>("/api/update", { parts }),
};

export const store = {
  storefront: () => get<Storefront>("/api/store"),
  search: (term: string) => get<{ apps: StoreApp[] }>(`/api/store/search?q=${enc(term)}`),
  app: (id: string) => get<StoreDetails>(`/api/store/app?id=${enc(id)}`),
  installed: () => get<{ apps: StoreInstalled[]; tasks: Record<string, StoreTask> }>("/api/store/installed"),
  updates: () => get<{ apps: string[] }>("/api/store/updates"),
  install: (id: string, name: string) => post("/api/store/install", { id, name }),
  remove: (id: string, name: string) => post("/api/store/remove", { id, name }),
  updateAll: () => post("/api/store/update"),
};

export const installer = {
  disks: () => get<{ disks: InstallDisk[] }>("/api/install/disks"),
  options: () => get<InstallOptions>("/api/install/options"),
};

export function openSocket(route: string) {
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return new WebSocket(`${protocol}//${location.host}${route}`);
}
