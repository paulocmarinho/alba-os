import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { screenHeight, screenWidth, toCss } from "../scale";
import { desktop, type Drive, type FileItem, type FileKind, files, type Place, trash } from "../api";
import { onEvent, publishEvent } from "../bridge";
import { initials, useAlba } from "../context";
import { errorText, formatDate, formatSize, type MessageKey, t, useT } from "../i18n";
import { Icon, type IconName } from "../components/Icon";

const KIND_ICONS: Record<FileKind, IconName> = {
  folder: "folder",
  image: "image",
  video: "video",
  audio: "music",
  text: "note",
  pdf: "file",
  archive: "archive",
  file: "file",
};

const KIND_LABELS: Partial<Record<FileKind, MessageKey>> = {
  image: "files.label.image",
  video: "files.label.video",
  audio: "files.label.audio",
  text: "files.label.text",
  pdf: "files.label.pdf",
  archive: "files.label.archive",
};

const FILE_COLORS: Record<FileKind, string> = {
  folder: "#8ee8cf",
  image: "#e483b6",
  video: "#9b78de",
  audio: "#ef7f7f",
  text: "#5c9ff0",
  pdf: "#ef6a5a",
  archive: "#9aa5b5",
  file: "#9aa5b5",
};

/** Colour and emblem of the system folders (Documents, Downloads…), whatever their localized name. */
const SPECIAL_FOLDERS: Record<string, { color: string; icon: IconName }> = {
  documents: { color: "#5c9ff0", icon: "file" },
  download: { color: "#3fb7cb", icon: "download" },
  pictures: { color: "#e483b6", icon: "image" },
  music: { color: "#9b78de", icon: "music" },
  videos: { color: "#ef9a55", icon: "video" },
  desktop: { color: "#5c9ff0", icon: "folder" },
};
const DEFAULT_FOLDER_COLOR = "#7d8ff0";

// The user's places are loaded once and shared by every folder drawing.
let placeIds = new Map<string, string>();
let placesLoaded: Promise<void> | null = null;
function loadPlaces() {
  placesLoaded ??= files
    .places()
    .then((r) => {
      placeIds = new Map(r.places.map((p) => [p.path, p.id]));
    })
    .catch(() => {
      placesLoaded = null;
    });
  return placesLoaded;
}

function specialFolder(path?: string) {
  const id = path ? placeIds.get(path) : undefined;
  return id ? SPECIAL_FOLDERS[id] : undefined;
}

/** A sidebar place's name: home and computer are named by the interface. */
function placeName(p: Place) {
  if (p.id === "home") return t("files.home");
  if (p.id === "computer") return t("files.computer");
  return p.name || p.path;
}

/** A big, coloured folder drawn by Alba (with an emblem on the system folders). */
export function FolderArt({ name, path }: { name: string; path?: string }) {
  const [, setReady] = useState(0);
  useEffect(() => {
    if (!placeIds.size) loadPlaces()?.then(() => setReady((n) => n + 1));
  }, []);
  const special = specialFolder(path);
  return (
    <span className="art-folder" style={{ "--color": special?.color || DEFAULT_FOLDER_COLOR } as CSSProperties} title={name}>
      <svg viewBox="0 0 80 64" aria-hidden="true">
        <path className="backdrop" d="M6 10a6 6 0 0 1 6-6h17.5a6 6 0 0 1 4.6 2.2L38 11h30a6 6 0 0 1 6 6v37a6 6 0 0 1-6 6H12a6 6 0 0 1-6-6Z" />
        <path className="front" d="M6 22a6 6 0 0 1 6-6h56a6 6 0 0 1 6 6v32a6 6 0 0 1-6 6H12a6 6 0 0 1-6-6Z" />
      </svg>
      {special && special.icon !== "folder" && (
        <span className="badge">
          <Icon name={special.icon} size={20} strokeWidth={2} />
        </span>
      )}
    </span>
  );
}

/** A sheet with a folded corner and a type label; images show their own thumbnail. */
export function FileArt({ item }: { item: Pick<FileItem, "name" | "path" | "kind" | "size"> }) {
  const ext = item.name.includes(".") ? item.name.split(".").pop()!.slice(0, 5).toUpperCase() : "";
  const labelKey = KIND_LABELS[item.kind];
  const label = (labelKey && t(labelKey)) || ext || t("files.label.file");
  if (item.kind === "image" && (item.size ?? 0) < 25 * 1024 * 1024) {
    return (
      <span className="art-thumbnail">
        <img src={files.url(item.path)} alt="" loading="lazy" draggable={false} />
      </span>
    );
  }
  return (
    <span className="art-file" style={{ "--color": FILE_COLORS[item.kind] || FILE_COLORS.file } as CSSProperties}>
      <svg viewBox="0 0 56 68" aria-hidden="true">
        <path className="sheet" d="M6 4h30l14 14v42a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4Z" />
        <path className="fold" d="M36 4v10a4 4 0 0 0 4 4h10" />
      </svg>
      <span className="label">{label}</span>
    </span>
  );
}

/** The file clipboard, shared by every Files window and the desktop (through the server). */
export type FileClipboard = { items: string[]; action: "copy" | "move" } | null;
let clipboard: FileClipboard = null;
const clipboardListeners = new Set<() => void>();
export function getClipboard() {
  return clipboard;
}
export function setClipboard(c: FileClipboard, tellOthers = true) {
  clipboard = c;
  clipboardListeners.forEach((f) => f());
  if (tellOthers) publishEvent({ type: "file_clipboard", clipboard: c });
}
onEvent((m) => m.type === "file_clipboard" && setClipboard(m.clipboard ?? null, false));

const DRAG_TYPE = "application/x-alba-files";
const TRASH = "trash";

export function Files({ start, windowId }: { start?: string; windowId: number }) {
  const t = useT();
  const { system, settings, open, toast, confirm, prompt, renameWindow, changeSettings } = useAlba();
  const [places, setPlaces] = useState<Place[]>([]);
  const [path, setPath] = useState(start || system.home);
  const [history, setHistory] = useState<string[]>([]);
  const [items, setItems] = useState<FileItem[]>([]);
  const [writable, setWritable] = useState(true);
  const [parent, setParent] = useState<string | null>(null);
  const [view, setView] = useState<"grid" | "list">("grid");
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<string[]>([]);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [clip, setClip] = useState(clipboard);
  const [drives, setDrives] = useState<Drive[]>([]);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  // item null = right click on an empty part of the folder
  const [menu, setMenu] = useState<{ item: FileItem | null; x: number; y: number } | null>(null);
  const [error, setError] = useState("");
  const inTrash = path === TRASH;

  const load = useCallback(async () => {
    setError("");
    try {
      if (inTrash) {
        const r = await trash.list();
        setItems(r.items);
        setWritable(false);
        setParent(null);
        renameWindow(windowId, t("common.trash"));
      } else {
        const r = await files.list(path);
        setItems(r.items);
        setWritable(r.writable);
        setParent(r.parent);
        renameWindow(windowId, r.path === system.home ? t("files.home") : r.path.split("/").pop() || "/");
      }
    } catch (e) {
      setError(errorText(e));
      setItems([]);
    }
  }, [path, inTrash, windowId, renameWindow, system.home, t]);

  const readDrives = useCallback(() => {
    files
      .drives()
      .then((r) => setDrives(r.drives))
      .catch(() => {});
  }, []);

  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    files.places().then((r) => setPlaces(r.places)).catch(() => {});
    readDrives();
    const timer = window.setInterval(readDrives, 4000); // a USB drive came or went
    const onClip = () => setClip(clipboard);
    clipboardListeners.add(onClip);
    const stop = onEvent((m) => m.type === "files_changed" && loadRef.current());
    return () => {
      window.clearInterval(timer);
      clipboardListeners.delete(onClip);
      stop();
    };
  }, [readDrives]);

  useEffect(() => {
    load();
    setSelection([]);
    setQuery("");
  }, [load]);

  useEffect(() => {
    if (!menu) return;
    const closeMenu = () => setMenu(null);
    window.addEventListener("pointerdown", closeMenu);
    return () => window.removeEventListener("pointerdown", closeMenu);
  }, [menu]);

  function go(target: string) {
    if (target === path) return;
    setHistory((h) => [...h, path]);
    setPath(target);
  }

  function back() {
    const previous = history[history.length - 1];
    if (!previous) return;
    setHistory((h) => h.slice(0, -1));
    setPath(previous);
  }

  function openItem(item: FileItem) {
    if (inTrash) return;
    if (item.type === "folder") return go(item.path);
    if (item.kind === "image") return open("viewer", { path: item.path });
    if (item.kind === "audio") return open("music", { open: { paths: [item.path], nonce: Date.now() } });
    if (item.kind === "text") return open("notes", { path: item.path });
    files.open(item.path).catch((e) => {
      if ((item.size ?? 0) < 512 * 1024 && item.kind === "file") open("notes", { path: item.path });
      else toast(errorText(e));
    });
  }

  // ------------------------------------------------ copy, cut, paste, drag
  const announceChange = () => publishEvent({ type: "files_changed" });

  async function pasteInto(target: string, paths: string[], action: "copy" | "move") {
    if (!paths.length) return;
    try {
      const r = await files.paste(paths, target, action);
      const n = r.items.length;
      if (n) toast(action === "move" ? t("files.moved", { count: n }) : t("files.copied", { count: n }));
      if (action === "move" && clipboard?.action === "move") setClipboard(null);
      load();
      announceChange();
    } catch (e) {
      toast(errorText(e));
    }
  }

  const copy = (action: "copy" | "move", paths = selection) => {
    if (!paths.length || inTrash) return;
    if (action === "move" && !writable) return toast(t("files.cannotCutHere"));
    setClipboard({ items: paths, action });
    toast(action === "move" ? t("files.cutHint", { count: paths.length }) : t("files.copyHint", { count: paths.length }));
  };
  const paste = () => {
    if (!clip || inTrash) return;
    if (!writable) return toast(t("files.cannotPasteHere"));
    pasteInto(path, clip.items, clip.action);
  };

  async function trashMany(paths: string[]) {
    for (const p of paths) {
      try {
        await trash.add(p);
      } catch (e) {
        toast(errorText(e));
        break;
      }
    }
    toast(paths.length === 1 ? t("files.trashedOne", { name: paths[0].split("/").pop() || "" }) : t("files.trashedMany", { count: paths.length }));
    load();
    announceChange();
  }

  function click(e: React.MouseEvent, item: FileItem) {
    if (e.ctrlKey || e.metaKey) {
      setSelection((s) => (s.includes(item.path) ? s.filter((x) => x !== item.path) : [...s, item.path]));
      setAnchor(item.path);
    } else if (e.shiftKey && anchor) {
      const order = [...folders, ...plainFiles].map((i) => i.path);
      const a = order.indexOf(anchor);
      const b = order.indexOf(item.path);
      if (a >= 0 && b >= 0) setSelection(order.slice(Math.min(a, b), Math.max(a, b) + 1));
    } else {
      setSelection([item.path]);
      setAnchor(item.path);
    }
  }

  function onKey(e: React.KeyboardEvent) {
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (ctrl && k === "c") copy("copy");
    else if (ctrl && k === "x") copy("move");
    else if (ctrl && k === "v") paste();
    else if (ctrl && k === "a") setSelection(visible.map((i) => i.path));
    else if (e.key === "Delete" && writable && !inTrash && selection.length) trashMany(selection);
    else if (e.key === "F2" && writable && selection.length === 1) {
      const it = items.find((i) => i.path === selection[0]);
      if (it) rename(it);
    } else if (e.key === "Backspace" && parent) go(parent);
    else if (e.key === "Escape") setSelection([]);
    else return;
    e.preventDefault();
  }

  // Dragging: dropping on a folder (or a sidebar place) moves; with Ctrl, copies.
  const dragFrom = (e: React.DragEvent, item: FileItem) => {
    if (inTrash) return e.preventDefault();
    const dragged = selection.includes(item.path) ? selection : [item.path];
    if (!selection.includes(item.path)) setSelection([item.path]);
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(dragged));
    e.dataTransfer.setData("text/plain", dragged.join("\n"));
    e.dataTransfer.effectAllowed = "copyMove";
  };
  const dropZone = (target: string, canDrop: boolean) =>
    canDrop
      ? {
          onDragOver: (e: React.DragEvent) => {
            if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = e.ctrlKey ? "copy" : "move";
            setDropTarget(target);
          },
          onDragLeave: () => setDropTarget((d) => (d === target ? null : d)),
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            setDropTarget(null);
            try {
              const list: string[] = JSON.parse(e.dataTransfer.getData(DRAG_TYPE) || "[]");
              const valid = list.filter((p) => p !== target);
              if (valid.length) pasteInto(target, valid, e.ctrlKey ? "copy" : "move");
            } catch {
              /* not ours */
            }
          },
        }
      : {};

  const driveName = (d: Drive) => d.label || t("files.drive");

  async function openDrive(d: Drive) {
    if (d.mountpoint) return go(d.mountpoint);
    try {
      const r = await files.mount(d.device);
      readDrives();
      if (r.path) go(r.path);
    } catch (e) {
      toast(errorText(e));
    }
  }
  async function eject(d: Drive) {
    try {
      if (d.mountpoint && (path === d.mountpoint || path.startsWith(d.mountpoint + "/"))) go(system.home);
      await files.eject(d.device);
      toast(t("files.safeToRemove", { name: driveName(d) }));
      readDrives();
    } catch (e) {
      toast(errorText(e));
    }
  }

  async function newFolder() {
    const name = await prompt({ title: t("files.newFolder"), text: t("files.folderName"), value: t("files.newFolder"), ok: t("files.create") });
    if (!name) return;
    try {
      await files.newFolder(path, name);
      load();
    } catch (e) {
      toast(errorText(e));
    }
  }

  async function newFile() {
    const name = await prompt({ title: t("files.newTextDocument"), text: t("files.fileName"), value: t("files.newDocumentName"), ok: t("files.create") });
    if (!name) return;
    try {
      const r = await files.newFile(path, name);
      load();
      announceChange();
      if (/\.(txt|md)$/i.test(name)) open("notes", { path: r.path });
    } catch (e) {
      toast(errorText(e));
    }
  }

  async function shortcutOnDesktop(paths: string[]) {
    try {
      for (const p of paths) await desktop.shortcut({ path: p });
      toast(t("files.shortcutsCreated", { count: paths.length }));
    } catch (e) {
      toast(errorText(e));
    }
  }

  async function rename(item: FileItem) {
    const name = await prompt({ title: t("common.rename"), text: t("files.newNameFor", { name: item.name }), value: item.name, ok: t("common.rename") });
    if (!name || name === item.name) return;
    try {
      await files.rename(item.path, name);
      load();
    } catch (e) {
      toast(errorText(e));
    }
  }

  async function moveToTrash(item: FileItem) {
    try {
      await trash.add(item.path);
      toast(t("files.trashedOne", { name: item.name }));
      load();
    } catch (e) {
      toast(errorText(e));
    }
  }

  async function restore(item: FileItem) {
    try {
      await trash.restore(item.path);
      toast(t("files.restored", { name: item.name }));
      load();
    } catch (e) {
      toast(errorText(e));
    }
  }

  async function emptyTrash() {
    const ok = await confirm({ title: t("files.emptyTrashTitle"), text: t("files.emptyTrashText"), ok: t("files.emptyTrash"), danger: true });
    if (!ok) return;
    await trash.empty().catch((e) => toast(errorText(e)));
    load();
  }

  const visible = items.filter((i) => !query || i.name.toLowerCase().includes(query.toLowerCase()));
  const folders = visible.filter((i) => i.type === "folder");
  const plainFiles = visible.filter((i) => i.type !== "folder");
  const usedPct = system.disk_total ? Math.round((system.disk_used / system.disk_total) * 100) : 0;
  const firstName = system.full_name.split(" ")[0];
  const title = inTrash ? t("common.trash") : path === system.home ? t("files.yourSpace") : path.split("/").pop() || t("files.computer");
  const subtitle = inTrash ? t("files.deletedItems") : path === system.home ? t("files.hello", { name: firstName }) : path;

  const card = (item: FileItem) => (
    <button
      key={item.path}
      className={`folder-card ${view === "grid" ? "tile" : ""} ${selection.includes(item.path) ? "chosen" : ""} ${dropTarget === item.path ? "drop-target" : ""} ${clip?.action === "move" && clip.items.includes(item.path) ? "clipped" : ""}`}
      onClick={(e) => click(e, item)}
      onDoubleClick={() => openItem(item)}
      onKeyDown={(e) => e.key === "Enter" && openItem(item)}
      draggable={!inTrash}
      onDragStart={(e) => dragFrom(e, item)}
      {...dropZone(item.path, item.type === "folder" && !inTrash)}
      onContextMenu={(e) => {
        e.preventDefault();
        if (!selection.includes(item.path)) setSelection([item.path]);
        setMenu({ item, x: toCss(e.clientX), y: toCss(e.clientY) });
      }}
    >
      {view === "grid" ? (
        item.type === "folder" ? (
          <FolderArt name={item.name} path={item.path} />
        ) : (
          <FileArt item={item} />
        )
      ) : (
        <span
          className="folder-icon"
          style={{ "--folder": item.type === "folder" ? specialFolder(item.path)?.color || DEFAULT_FOLDER_COLOR : FILE_COLORS[item.kind] || FILE_COLORS.file } as CSSProperties}
        >
          <Icon name={item.type === "folder" ? specialFolder(item.path)?.icon || "folder" : KIND_ICONS[item.kind] || "file"} size={20} strokeWidth={1.7} />
        </span>
      )}
      <span className="folder-copy">
        <strong title={item.name}>{item.name}</strong>
        <small>
          {inTrash ? item.original : item.type === "folder" ? t("files.folder") : formatSize(item.size)}
          {!inTrash && item.modified ? ` · ${formatDate(item.modified * 1000, { day: "numeric", month: "numeric", year: "numeric" })}` : ""}
        </small>
      </span>
      <span
        className="more-options"
        role="button"
        tabIndex={-1}
        aria-label={t("files.optionsFor", { name: item.name })}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          if (!selection.includes(item.path)) setSelection([item.path]);
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          setMenu({ item, x: r.left, y: r.bottom + 4 });
        }}
      >
        <Icon name="more" size={17} />
      </span>
    </button>
  );

  const run = (f: () => void) => () => {
    setMenu(null);
    f();
  };

  return (
    <div className="window-body app-files" tabIndex={-1} onKeyDown={onKey}>
      <aside className="sidebar">
        <div className="profile">
          <div className="avatar">{initials(system.full_name)}</div>
          <div>
            <strong>{system.full_name}</strong>
            <span>
              {system.user}@{system.hostname}
            </span>
          </div>
        </div>
        <p className="eyebrow">{t("files.places")}</p>
        {places.map((p) => (
          <button
            key={p.path}
            className={`${path === p.path ? "active" : ""} ${dropTarget === p.path ? "drop-target" : ""}`}
            onClick={() => go(p.path)}
            {...dropZone(p.path, p.path !== "/")}
          >
            <Icon name={p.icon as IconName} size={18} />
            <span>{placeName(p)}</span>
          </button>
        ))}
        {drives.length > 0 && <p className="eyebrow">{t("files.drives")}</p>}
        {drives.map((d) => (
          <div key={d.device} className="drive-row">
            <button
              className={`${d.mountpoint && path.startsWith(d.mountpoint) ? "active" : ""} ${dropTarget === d.mountpoint ? "drop-target" : ""}`}
              onClick={() => openDrive(d)}
              title={`${driveName(d)} · ${formatSize(d.size)}`}
              {...dropZone(d.mountpoint || "", !!d.mountpoint)}
            >
              <Icon name="usb" size={18} />
              <span>{driveName(d)}</span>
            </button>
            {d.mountpoint && (
              <button className="eject" onClick={() => eject(d)} aria-label={t("files.ejectName", { name: driveName(d) })} title={t("files.eject")}>
                <Icon name="eject" size={14} />
              </button>
            )}
          </div>
        ))}
        <button className={inTrash ? "active" : ""} onClick={() => go(TRASH)}>
          <Icon name="trash" size={18} />
          <span>{t("common.trash")}</span>
        </button>
        <div className="storage">
          <div className="storage-label">
            <span>{t("files.storage")}</span>
            <span>{usedPct}%</span>
          </div>
          <div className="storage-bar">
            <span style={{ width: `${usedPct}%` }} />
          </div>
          <small>{t("files.usedOf", { used: formatSize(system.disk_used), total: formatSize(system.disk_total) })}</small>
        </div>
      </aside>

      <div className="file-content">
        <div className="nav-bar">
          <button onClick={back} disabled={!history.length} aria-label={t("common.back")}>
            <Icon name="back" size={17} />
          </button>
          <button onClick={() => parent && go(parent)} disabled={!parent} aria-label={t("files.up")}>
            <Icon name="up" size={17} />
          </button>
          <div className="window-actions">
            <button className={view === "grid" ? "selected" : ""} onClick={() => setView("grid")} aria-label={t("files.grid")}>
              <Icon name="grid" size={17} />
            </button>
            <button className={view === "list" ? "selected" : ""} onClick={() => setView("list")} aria-label={t("files.list")}>
              <Icon name="list" size={17} />
            </button>
          </div>
        </div>

        <div className="content-heading">
          <div>
            <p className="eyebrow">{subtitle}</p>
            <h1>{title}</h1>
          </div>
          <label className="file-search">
            <Icon name="search" size={17} />
            <input aria-label={t("files.searchFolder")} placeholder={t("common.search")} value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
        </div>

        {error && <p className="toast-error">{error}</p>}

        <section
          className="folder-section"
          onClick={(e) => (e.target as HTMLElement).closest(".folder-card") === null && setSelection([])}
          onContextMenu={(e) => {
            if ((e.target as HTMLElement).closest(".folder-card") || inTrash) return;
            e.preventDefault();
            setSelection([]);
            setMenu({ item: null, x: toCss(e.clientX), y: toCss(e.clientY) });
          }}
          {...dropZone(path, writable && !inTrash)}
        >
          <div className="section-title">
            <h2>{inTrash ? t("files.itemCount", { count: visible.length }) : t("files.folders")}</h2>
            {inTrash ? (
              <button className="new-folder" onClick={emptyTrash} disabled={!items.length}>
                <Icon name="trash" size={15} /> {t("files.emptyTrash")}
              </button>
            ) : (
              writable && (
                <span className="folder-actions">
                  {clip && (
                    <button className="new-folder" onClick={paste} title={t("files.pasteShortcut")}>
                      <Icon name="paste" size={15} /> {clip.items.length > 1 ? t("files.pasteItems", { count: clip.items.length }) : t("files.paste")}
                    </button>
                  )}
                  <button className="new-folder" onClick={newFolder}>
                    <Icon name="plus" size={15} /> {t("files.newFolder")}
                  </button>
                </span>
              )
            )}
          </div>
          {inTrash ? (
            <div className={`folder-grid ${view === "list" ? "list" : ""}`}>{visible.map(card)}</div>
          ) : (
            <>
              <div className={`folder-grid ${view === "list" ? "list" : ""}`}>{folders.map(card)}</div>
              {plainFiles.length > 0 && (
                <>
                  <div className="section-title files-title">
                    <h2>{t("app.files")}</h2>
                  </div>
                  <div className={`folder-grid ${view === "list" ? "list" : ""}`}>{plainFiles.map(card)}</div>
                </>
              )}
            </>
          )}
          {!error && visible.length === 0 && (
            <p className="empty">{query ? t("files.nothingFound") : inTrash ? t("files.trashEmpty") : t("files.folderEmpty")}</p>
          )}
        </section>

        <footer className="system-footer status-bar">
          <span>{selection.length > 1 ? t("files.selectedOf", { count: selection.length, total: visible.length }) : t("files.itemCount", { count: visible.length })}</span>
          <span>•</span>
          <span>{t("files.available", { size: formatSize(Math.max(0, system.disk_total - system.disk_used)) })}</span>
        </footer>
      </div>

      {menu &&
        createPortal(
          <div
            className={`context-menu ${settings.theme === "dark" ? "theme-dark" : ""}`}
            style={{ left: Math.min(menu.x, screenWidth() - 250), top: Math.min(menu.y, screenHeight() - 300) }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {!menu.item ? (
              <>
                {writable ? (
                  <>
                    <button onClick={run(newFolder)}>
                      <Icon name="folder" size={16} /> {t("files.newFolder")}
                    </button>
                    <button onClick={run(newFile)}>
                      <Icon name="file" size={16} /> {t("files.newTextDocument")}
                    </button>
                    {clip && (
                      <button onClick={run(paste)}>
                        <Icon name="paste" size={16} /> {clip.items.length > 1 ? t("files.pasteItems", { count: clip.items.length }) : t("files.paste")}
                      </button>
                    )}
                    <hr />
                  </>
                ) : (
                  <span className="context-menu-note">{t("files.readOnlyHere")}</span>
                )}
                <button onClick={run(() => setSelection(visible.map((i) => i.path)))}>
                  <Icon name="check" size={16} /> {t("files.selectAll")}
                </button>
                <button onClick={run(() => setView(view === "grid" ? "list" : "grid"))}>
                  <Icon name={view === "grid" ? "list" : "grid"} size={16} /> {view === "grid" ? t("files.viewAsList") : t("files.viewAsGrid")}
                </button>
                <button onClick={run(load)}>
                  <Icon name="restart" size={16} /> {t("files.refresh")}
                </button>
              </>
            ) : inTrash ? (
              <button onClick={run(() => restore(menu.item!))}>
                <Icon name="restore" size={16} /> {t("files.restore")}
              </button>
            ) : (
              <MenuForItem
                item={menu.item}
                several={selection.length > 1}
                count={selection.length}
                writable={writable}
                canPasteInto={!!clip && menu.item.type === "folder"}
                run={run}
                onOpen={() => openItem(menu.item!)}
                onWallpaper={() => {
                  changeSettings({ wallpaper: "custom", wallpaper_file: menu.item!.path, wallpaper_chosen: true });
                  toast(t("files.wallpaperChanged"));
                }}
                onCopy={() => copy("copy")}
                onCut={() => copy("move")}
                onShortcut={() => shortcutOnDesktop(selection.length > 1 ? selection : [menu.item!.path])}
                onPasteInto={() => clip && pasteInto(menu.item!.path, clip.items, clip.action)}
                onRename={() => rename(menu.item!)}
                onTrash={() => (selection.length > 1 ? trashMany(selection) : moveToTrash(menu.item!))}
              />
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}

function MenuForItem(p: {
  item: FileItem;
  several: boolean;
  count: number;
  writable: boolean;
  canPasteInto: boolean;
  run: (f: () => void) => () => void;
  onOpen: () => void;
  onWallpaper: () => void;
  onCopy: () => void;
  onCut: () => void;
  onShortcut: () => void;
  onPasteInto: () => void;
  onRename: () => void;
  onTrash: () => void;
}) {
  const t = useT();
  return (
    <>
      <button onClick={p.run(p.onOpen)}>
        <Icon name="chevron" size={16} /> {t("common.open")}
      </button>
      {p.item.kind === "image" && (
        <button onClick={p.run(p.onWallpaper)}>
          <Icon name="image" size={16} /> {t("files.useAsWallpaper")}
        </button>
      )}
      <button onClick={p.run(p.onCopy)}>
        <Icon name="copy" size={16} /> {p.several ? t("files.copyItems", { count: p.count }) : t("files.copy")}
      </button>
      {p.writable && (
        <button onClick={p.run(p.onCut)}>
          <Icon name="cut" size={16} /> {t("files.cut")}
        </button>
      )}
      <button onClick={p.run(p.onShortcut)}>
        <Icon name="monitor" size={16} /> {t("files.createShortcut")}
      </button>
      {p.canPasteInto && (
        <button onClick={p.run(p.onPasteInto)}>
          <Icon name="paste" size={16} /> {t("files.pasteIntoFolder")}
        </button>
      )}
      {p.writable && (
        <>
          {!p.several && (
            <button onClick={p.run(p.onRename)}>
              <Icon name="edit" size={16} /> {t("common.rename")}
            </button>
          )}
          <button className="danger" onClick={p.run(p.onTrash)}>
            <Icon name="trash" size={16} /> {p.several ? t("files.moveItemsToTrash", { count: p.count }) : t("files.moveToTrash")}
          </button>
        </>
      )}
    </>
  );
}

