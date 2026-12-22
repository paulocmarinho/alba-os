import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, desktop, files, trash, type DesktopItem, type FileItem } from "../api";
import { isAppId, useAlba } from "../context";
import { onEvent, publishEvent, toShell } from "../bridge";
import { FileArt, FolderArt, getClipboard, setClipboard } from "../apps/Files";
import { errorText, useT } from "../i18n";
import { AppArtwork, type ArtId } from "./AppArt";
import { Icon } from "./Icon";

type Menu = { item: DesktopItem | null; x: number; y: number };

// Icon grid (page px): top margin (bar), bottom (dock), right margin and cell size.
const TOP = 54;
const BOTTOM = 110;
const RIGHT = 18;
const CELL_W = 104;
const CELL_H = 116;

/**
 * Icons on the desktop (the user's Desktop folder), in columns from the right, with a
 * right-click menu: new folder, new document, paste, wallpaper…
 */
export function Desktop() {
  const t = useT();
  const { open, toast, prompt, confirm, settings, changeSettings } = useAlba();
  const [folder, setFolder] = useState("");
  const [items, setItems] = useState<DesktopItem[]>([]);
  const [selection, setSelection] = useState<string[]>([]);
  const [menu, setMenu] = useState<Menu | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [screen, setScreen] = useState({ width: window.innerWidth, height: window.innerHeight });
  useEffect(() => {
    const onResize = () => setScreen({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // ---- places on the grid (column 0 = right, like the Mac); what the user dragged is saved
  const rows = Math.max(1, Math.floor((screen.height - TOP - BOTTOM) / CELL_H));
  const columns = Math.max(1, Math.floor((screen.width - RIGHT - 20) / CELL_W));
  const fileName = (it: DesktopItem) => it.path.split("/").pop() || it.name;
  const saved = settings.desktop_positions || {};
  const places = useMemo(() => {
    const taken = new Set<string>();
    const map = new Map<string, [number, number]>();
    for (const it of items) {
      const p = saved[fileName(it)];
      if (p && p[0] < columns && p[1] < rows && !taken.has(`${p[0]},${p[1]}`)) {
        map.set(it.path, p);
        taken.add(`${p[0]},${p[1]}`);
      }
    }
    let c = 0;
    let r = 0;
    for (const it of items) {
      if (map.has(it.path)) continue;
      while (taken.has(`${c},${r}`)) {
        r++;
        if (r >= rows) (r = 0), c++;
      }
      map.set(it.path, [c, r]);
      taken.add(`${c},${r}`);
    }
    return map;
  }, [items, saved, rows, columns]);

  // ---- dragging icons
  type Drag = { paths: string[]; x0: number; y0: number; dx: number; dy: number; active: boolean };
  const [drag, setDragState] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const justDragged = useRef(false);
  const setDrag = (d: Drag | null) => {
    dragRef.current = d;
    setDragState(d);
  };

  function cellAt(x: number, y: number): [number, number] {
    const c = Math.min(columns - 1, Math.max(0, Math.floor((screen.width - RIGHT - x) / CELL_W)));
    const r = Math.min(rows - 1, Math.max(0, Math.floor((y - TOP) / CELL_H)));
    return [c, r];
  }

  function dropIcons(e: React.PointerEvent) {
    const d = dragRef.current;
    setDrag(null);
    if (!d?.active) return;
    justDragged.current = true;
    window.setTimeout(() => (justDragged.current = false), 60);
    const [c, r] = cellAt(e.clientX, e.clientY);
    // Dropped on a folder: move into it.
    const target = items.find((i) => !d.paths.includes(i.path) && i.type === "folder" && places.get(i.path)?.[0] === c && places.get(i.path)?.[1] === r);
    if (target) {
      files
        .paste(d.paths, target.path, "move")
        .then(changed)
        .catch((er) => toast(errorText(er)));
      return;
    }
    // Every icon moves as far as the one that was picked up; if the place is taken, it goes to the nearest empty one.
    const main = places.get(d.paths[0]) || [0, 0];
    const dc = c - main[0];
    const dr = r - main[1];
    const positions: Record<string, [number, number]> = {};
    const taken = new Set<string>();
    for (const it of items) {
      if (d.paths.includes(it.path)) continue;
      const p = places.get(it.path)!;
      positions[fileName(it)] = p;
      taken.add(`${p[0]},${p[1]}`);
    }
    for (const path of d.paths) {
      const p = places.get(path) || [0, 0];
      let tc = Math.min(columns - 1, Math.max(0, p[0] + dc));
      let tr = Math.min(rows - 1, Math.max(0, p[1] + dr));
      if (taken.has(`${tc},${tr}`)) {
        let best: [number, number] | null = null;
        let distance = Infinity;
        for (let cc = 0; cc < columns; cc++)
          for (let rr = 0; rr < rows; rr++) {
            if (taken.has(`${cc},${rr}`)) continue;
            const dist = (cc - tc) ** 2 + (rr - tr) ** 2;
            if (dist < distance) (distance = dist), (best = [cc, rr]);
          }
        if (!best) continue;
        [tc, tr] = best;
      }
      taken.add(`${tc},${tr}`);
      const it = items.find((i) => i.path === path);
      if (it) positions[fileName(it)] = [tc, tr];
    }
    changeSettings({ desktop_positions: positions });
  }

  const load = useCallback(() => {
    desktop
      .list()
      .then((r) => {
        setFolder(r.path);
        setItems(r.items);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
    const timer = window.setInterval(load, 4000);
    const stop = onEvent((m) => (m.type === "desktop" || m.type === "files_changed") && load());
    return () => {
      window.clearInterval(timer);
      stop();
    };
  }, [load]);

  useEffect(() => {
    if (!menu) return;
    const closeMenu = () => setMenu(null);
    window.addEventListener("pointerdown", closeMenu);
    window.addEventListener("blur", closeMenu);
    return () => {
      window.removeEventListener("pointerdown", closeMenu);
      window.removeEventListener("blur", closeMenu);
    };
  }, [menu]);

  const changed = () => {
    load();
    publishEvent({ type: "files_changed" });
  };

  function openItem(it: DesktopItem) {
    if (it.type === "app") {
      if (isAppId(it.alba_app)) open(it.alba_app);
      else toShell({ type: "launch", desktop: it.path });
    } else if (it.type === "folder") open("files", { start: it.path });
    else if (it.kind === "image") open("viewer", { path: it.path });
    else if (it.kind === "text") open("notes", { path: it.path });
    else if (it.kind === "audio") open("music", { open: { paths: [it.path], nonce: Date.now() } });
    else files.open(it.path).catch((e) => toast(errorText(e)));
  }

  async function newFolder() {
    const name = await prompt({ title: t("files.newFolder"), text: t("files.folderName"), value: t("files.newFolder"), ok: t("files.create") });
    if (!name) return;
    await files.newFolder(folder, name).then(changed).catch((e) => toast(errorText(e)));
  }

  async function newFile() {
    const name = await prompt({ title: t("files.newTextDocument"), text: t("files.fileName"), value: t("files.newDocumentName"), ok: t("files.create") });
    if (!name) return;
    await files.newFile(folder, name).then(changed).catch((e) => toast(errorText(e)));
  }

  async function rename(it: DesktopItem) {
    const current = it.path.split("/").pop() || it.name;
    const name = await prompt({ title: t("common.rename"), text: t("files.newNameFor", { name: it.name }), value: current, ok: t("common.rename") });
    if (!name || name === current) return;
    await files.rename(it.path, name).then(changed).catch((e) => toast(errorText(e)));
  }

  async function moveToTrash(paths: string[]) {
    const shortcuts = items.filter((i) => paths.includes(i.path) && (i.shortcut || i.type === "app"));
    // Removing a shortcut never deletes the original; it still goes to the Trash (so it can be undone).
    if (shortcuts.length !== paths.length && paths.length > 1 && !(await confirm({ title: t("files.confirmTrash", { count: paths.length }), ok: t("files.move") })))
      return;
    for (const p of paths) await trash.add(p).catch((e) => toast(errorText(e)));
    setSelection([]);
    changed();
  }

  function paste() {
    const clip = getClipboard();
    if (!clip) return;
    files
      .paste(clip.items, folder, clip.action)
      .then(() => {
        if (clip.action === "move") setClipboard(null);
        changed();
      })
      .catch((e) => toast(errorText(e)));
  }

  function onKey(e: React.KeyboardEvent) {
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (e.key === "Enter" && selection.length) items.filter((i) => selection.includes(i.path)).forEach(openItem);
    else if (e.key === "Delete" && selection.length) moveToTrash(selection);
    else if (e.key === "F2" && selection.length === 1) {
      const it = items.find((i) => i.path === selection[0]);
      if (it) rename(it);
    } else if (ctrl && k === "a") setSelection(items.map((i) => i.path));
    else if (ctrl && (k === "c" || k === "x") && selection.length) setClipboard({ items: selection, action: k === "c" ? "copy" : "move" });
    else if (ctrl && k === "v") paste();
    else if (e.key === "Escape") setSelection([]);
    else return;
    e.preventDefault();
  }

  const icon = (it: DesktopItem) => {
    if (it.type === "app") {
      if (it.alba_app) return <AppArtwork id={it.alba_app as ArtId} />;
      return it.icon ? <img src={it.icon} alt="" draggable={false} /> : <Icon name="globe" size={40} />;
    }
    if (it.type === "folder") return <FolderArt name={it.name} path={it.path} />;
    return <FileArt item={it as FileItem} />;
  };

  const options = (m: Menu) => {
    const it = m.item;
    const run = (f: () => void) => () => {
      setMenu(null);
      f();
    };
    if (!it)
      return (
        <>
          <button onClick={run(newFolder)}>
            <Icon name="folder" size={16} /> {t("files.newFolder")}
          </button>
          <button onClick={run(newFile)}>
            <Icon name="file" size={16} /> {t("files.newTextDocument")}
          </button>
          {getClipboard() && (
            <button onClick={run(paste)}>
              <Icon name="paste" size={16} /> {t("files.paste")}
            </button>
          )}
          <hr />
          <button onClick={run(() => toShell({ type: "launchpad" }))}>
            <Icon name="grid" size={16} /> {t("desktop.addApp")}
          </button>
          <button onClick={run(() => changeSettings({ desktop_positions: {} }))}>
            <Icon name="grid" size={16} /> {t("desktop.sortByName")}
          </button>
          <button onClick={run(() => open("files", { start: folder }))}>
            <Icon name="folder" size={16} /> {t("desktop.openInFiles")}
          </button>
          <button onClick={run(() => open("settings", { section: "appearance" }))}>
            <Icon name="image" size={16} /> {t("desktop.changeWallpaper")}
          </button>
        </>
      );
    const several = selection.length > 1 && selection.includes(it.path);
    return (
      <>
        <button onClick={run(() => (several ? items.filter((i) => selection.includes(i.path)).forEach(openItem) : openItem(it)))}>
          <Icon name="chevron" size={16} /> {several ? t("files.openItems", { count: selection.length }) : t("common.open")}
        </button>
        {it.type !== "app" && (
          <button onClick={run(() => setClipboard({ items: several ? selection : [it.path], action: "copy" }))}>
            <Icon name="copy" size={16} /> {t("files.copy")}
          </button>
        )}
        {!several && (
          <button onClick={run(() => rename(it))}>
            <Icon name="edit" size={16} /> {t("common.rename")}
          </button>
        )}
        {it.kind === "image" && !several && (
          <button onClick={run(() => api.saveSettings({ wallpaper: "custom", wallpaper_file: it.path, wallpaper_chosen: true }))}>
            <Icon name="image" size={16} /> {t("files.useAsWallpaper")}
          </button>
        )}
        <hr />
        <button className="danger" onClick={run(() => moveToTrash(several ? selection : [it.path]))}>
          <Icon name="trash" size={16} /> {it.shortcut || it.type === "app" ? t("desktop.removeShortcut") : t("files.moveToTrash")}
        </button>
      </>
    );
  };

  return (
    <div
      className="desktop-area"
      ref={root}
      tabIndex={-1}
      onKeyDown={onKey}
      onPointerDown={(e) => {
        if (!(e.target as HTMLElement).closest(".desktop-item, .context-menu")) setSelection([]);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if ((e.target as HTMLElement).closest(".desktop-item")) return;
        setSelection([]);
        setMenu({ item: null, x: e.clientX, y: e.clientY });
      }}
    >
      <div className={`desktop-grid ${drag?.active ? "dragging" : ""}`}>
        {drag?.active &&
          (() => {
            const [c, r] = cellAt(drag.x0 + drag.dx, drag.y0 + drag.dy);
            return <span className="desktop-drop" style={{ right: RIGHT + c * CELL_W, top: TOP + r * CELL_H }} />;
          })()}
        {items.map((it) => {
          const [c, r] = places.get(it.path) || [0, 0];
          const moving = drag?.active && drag.paths.includes(it.path);
          return (
            <button
              key={it.path}
              className={`desktop-item ${selection.includes(it.path) ? "chosen" : ""} ${moving ? "moving" : ""}`}
              title={it.name}
              style={{ right: RIGHT + c * CELL_W, top: TOP + r * CELL_H, transform: moving ? `translate(${drag!.dx}px, ${drag!.dy}px)` : undefined }}
              onPointerDown={(e) => {
                if (e.button === 2 && selection.includes(it.path)) return;
                let group = [it.path];
                if (e.ctrlKey) setSelection((s) => (s.includes(it.path) ? s.filter((x) => x !== it.path) : [...s, it.path]));
                else if (selection.includes(it.path)) group = selection;
                else setSelection([it.path]);
                if (e.button !== 0 || e.ctrlKey) return;
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                setDrag({ paths: group, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0, active: false });
              }}
              onPointerMove={(e) => {
                const d = dragRef.current;
                if (!d) return;
                const dx = e.clientX - d.x0;
                const dy = e.clientY - d.y0;
                if (!d.active && Math.hypot(dx, dy) < 6) return;
                setDrag({ ...d, dx, dy, active: true });
              }}
              onPointerUp={dropIcons}
              onPointerCancel={() => setDrag(null)}
              onDoubleClick={() => !justDragged.current && openItem(it)}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ item: it, x: e.clientX, y: e.clientY });
              }}
            >
              <span className={`desktop-icon ${it.type}`}>{icon(it)}</span>
              <span className="desktop-name">{it.name.replace(/\.desktop$/, "")}</span>
              {it.shortcut && <span className="desktop-arrow" aria-label={t("desktop.shortcut")} />}
            </button>
          );
        })}
      </div>
      {menu && (
        <div
          className={`context-menu desktop-menu ${settings.theme === "dark" ? "theme-dark" : ""}`}
          style={{ left: Math.min(menu.x, window.innerWidth - 250), top: Math.min(menu.y, window.innerHeight - 320) }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {options(menu)}
        </div>
      )}
    </div>
  );
}
