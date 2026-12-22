import { useEffect, useState } from "react";
import { files } from "../api";
import { useAlba } from "../context";
import { errorText, formatNumber, useT } from "../i18n";
import { Icon } from "../components/Icon";

/** The user's Documents folder (localized name), falling back to the home folder. */
async function documentsFolder(home: string) {
  try {
    const { places } = await files.places();
    return places.find((p) => p.id === "documents")?.path || home;
  } catch {
    return home;
  }
}

/** A simple text editor: opens, edits and saves text files. */
export function Notes({ path: initialPath, windowId }: { path?: string; windowId: number }) {
  const t = useT();
  const { system, toast, prompt, confirm, renameWindow } = useAlba();
  const [path, setPath] = useState<string | null>(initialPath ?? null);
  const [text, setText] = useState("");
  const [original, setOriginal] = useState("");
  const [writable, setWritable] = useState(true);
  const [loading, setLoading] = useState(!!initialPath);

  useEffect(() => {
    if (!initialPath) return;
    files
      .readText(initialPath)
      .then((r) => {
        setText(r.content);
        setOriginal(r.content);
        setWritable(r.writable);
      })
      .catch((e) => toast(errorText(e)))
      .finally(() => setLoading(false));
  }, [initialPath, toast]);

  const name = path ? path.split("/").pop()! : t("notes.untitled");
  const modified = text !== original;

  useEffect(() => {
    renameWindow(windowId, `${modified ? "• " : ""}${name}`);
  }, [name, modified, windowId, renameWindow]);

  async function save(saveAs = false) {
    let target = path;
    if (!target || saveAs || !writable) {
      const chosen = await prompt({
        title: t("notes.saveTitle"),
        text: t("notes.saveHint"),
        value: path ? name : t("notes.defaultName"),
        ok: t("common.save"),
      });
      if (!chosen) return;
      target = `${await documentsFolder(system.home)}/${chosen.includes(".") ? chosen : `${chosen}.txt`}`;
    }
    try {
      const r = await files.writeText(target, text);
      setPath(r.path);
      setOriginal(text);
      setWritable(true);
      toast(t("notes.saved"));
    } catch (e) {
      toast(errorText(e));
    }
  }

  async function newNote() {
    if (modified && !(await confirm({ title: t("notes.discardTitle"), text: t("notes.discardText"), ok: t("notes.discard"), danger: true }))) return;
    setPath(null);
    setText("");
    setOriginal("");
    setWritable(true);
  }

  return (
    <div className="app-notes">
      <div className="notes-bar">
        <button onClick={newNote}>
          <Icon name="plus" size={16} /> {t("notes.new")}
        </button>
        <button onClick={() => save(false)} className="primary" disabled={!modified && !!path}>
          <Icon name="check" size={16} /> {t("common.save")}
        </button>
        <button onClick={() => save(true)}>{t("notes.saveAs")}</button>
        <span className="notes-info">
          {!writable && `${t("notes.readOnly")} · `}
          {t("notes.characters", { count: text.length, n: formatNumber(text.length) })}
        </span>
      </div>
      <textarea
        className="notes-text"
        aria-label={t("notes.textLabel")}
        spellCheck={false}
        value={loading ? t("notes.opening") : text}
        disabled={loading}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.ctrlKey && e.key.toLowerCase() === "s") {
            e.preventDefault();
            save(false);
          }
        }}
        placeholder={t("notes.placeholder")}
      />
    </div>
  );
}

export function Viewer({ path }: { path: string }) {
  return (
    <div className="app-viewer">
      <img src={files.url(path)} alt={path.split("/").pop()} />
    </div>
  );
}
