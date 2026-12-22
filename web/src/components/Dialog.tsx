import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";

export type DialogRequest =
  | { kind: "confirm"; title: string; text?: string; ok?: string; danger?: boolean; resolve: (v: boolean) => void }
  | { kind: "prompt"; title: string; text?: string; value?: string; ok?: string; password?: boolean; danger?: boolean; resolve: (v: string | null) => void };

/** Confirmation and text-input dialogs (useAlba().confirm / prompt). */
export function DialogBox({ d, close }: { d: DialogRequest; close: () => void }) {
  const t = useT();
  const [value, setValue] = useState(d.kind === "prompt" ? d.value ?? "" : "");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (d.kind === "prompt") {
      field.current?.focus();
      field.current?.select();
    }
  }, [d]);
  const cancel = () => {
    if (d.kind === "confirm") d.resolve(false);
    else d.resolve(null);
    close();
  };
  const accept = () => {
    if (d.kind === "confirm") d.resolve(true);
    else d.resolve((d.password ? value : value.trim()) || null);
    close();
  };
  return (
    <div className="dialog-backdrop" onPointerDown={cancel}>
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={d.title}
        onPointerDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          accept();
        }}
        onKeyDown={(e) => e.key === "Escape" && cancel()}
      >
        <h2>{d.title}</h2>
        {d.text && <p>{d.text}</p>}
        {d.kind === "prompt" && (
          <input
            ref={field}
            type={d.password ? "password" : "text"}
            placeholder={d.password ? t("common.yourPassword") : undefined}
            autoComplete="off"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-label={d.title}
          />
        )}
        <div className="dialog-actions">
          <button type="button" onClick={cancel} autoFocus={d.kind === "confirm"}>
            {t("common.cancel")}
          </button>
          <button type="submit" className={`primary ${d.danger ? "danger" : ""}`}>
            {d.ok || t("common.ok")}
          </button>
        </div>
      </form>
    </div>
  );
}
