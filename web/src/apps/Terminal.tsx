import { useEffect, useReducer, useRef, useState } from "react";
import { openSocket } from "../api";
import { useT } from "../i18n";
import { type Cell, type Style, TerminalScreen } from "../terminal/vt";

const FG = "#e1e7f6";
const BG = "transparent";

function cssStyle(s: Style): React.CSSProperties {
  let fg = s.fg ?? FG;
  let bg = s.bg ?? BG;
  if (s.inverse) {
    [fg, bg] = [s.bg ?? "#131a2c", s.fg ?? FG];
  }
  return {
    color: fg,
    background: bg === "transparent" ? undefined : bg,
    fontWeight: s.bold ? 700 : undefined,
    opacity: s.faint ? 0.7 : undefined,
    textDecoration: s.underline ? "underline" : undefined,
  };
}

function sameStyle(a: Style, b: Style) {
  return a.fg === b.fg && a.bg === b.bg && a.bold === b.bold && a.inverse === b.inverse && a.underline === b.underline && a.faint === b.faint;
}

function Row({ cells, cursor }: { cells: Cell[]; cursor: number }) {
  const parts: React.ReactNode[] = [];
  let i = 0;
  while (i < cells.length) {
    if (i === cursor) {
      parts.push(
        <span key={i} className="terminal-cursor">
          {cells[i].c}
        </span>,
      );
      i++;
      continue;
    }
    let j = i + 1;
    while (j < cells.length && j !== cursor && sameStyle(cells[j].e, cells[i].e)) j++;
    parts.push(
      <span key={i} style={cssStyle(cells[i].e)}>
        {cells
          .slice(i, j)
          .map((c) => c.c)
          .join("")}
      </span>,
    );
    i = j;
  }
  return <div className="terminal-line">{parts}</div>;
}

/** A real terminal (bash) with Alba's own emulator. */
export function Terminal({ active }: { active: boolean }) {
  const t = useT();
  const screen = useRef(new TerminalScreen(80, 24));
  const socket = useRef<WebSocket | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [ended, setEnded] = useState(false);
  const frame = useRef(0);

  const schedule = () => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      redraw();
      const el = area.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
  };

  const send = (data: string) => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify({ type: "input", data }));
  };

  useEffect(() => {
    const ws = openSocket("/ws/terminal");
    socket.current = ws;
    screen.current.reply = send;
    ws.onopen = () => fitSize();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === "output") {
        screen.current.write(msg.data);
        schedule();
      } else if (msg.type === "exit") {
        setEnded(true);
      }
    };
    ws.onclose = () => setEnded(true);
    return () => ws.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function fitSize() {
    const el = area.current;
    const m = measure.current;
    if (!el || !m) return;
    const w = m.getBoundingClientRect().width / 10 || 8;
    const h = m.getBoundingClientRect().height || 17;
    const cols = Math.floor((el.clientWidth - 24) / w);
    const rows = Math.floor((el.clientHeight - 20) / h);
    screen.current.resize(cols, rows);
    if (socket.current?.readyState === WebSocket.OPEN)
      socket.current.send(JSON.stringify({ type: "resize", cols: screen.current.cols, rows: screen.current.rows }));
    schedule();
  }

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const observer = new ResizeObserver(() => fitSize());
    observer.observe(el);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (active) input.current?.focus();
  }, [active]);

  function onKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.ctrlKey && e.shiftKey && (e.key === "C" || e.key === "c")) {
      const text = window.getSelection()?.toString();
      if (text) navigator.clipboard?.writeText(text).catch(() => {});
      e.preventDefault();
      return;
    }
    if (e.ctrlKey && e.shiftKey && (e.key === "V" || e.key === "v")) return; // let the paste event happen
    const seq = screen.current.keySequence(e);
    if (seq !== null) {
      e.preventDefault();
      send(seq);
    }
  }

  function onInput(e: React.FormEvent<HTMLTextAreaElement>) {
    const target = e.currentTarget;
    if ((e.nativeEvent as InputEvent).isComposing) return;
    if (target.value) {
      send(target.value.replace(/\n/g, "\r"));
      target.value = "";
    }
  }

  function onPaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    e.preventDefault();
    const text = e.clipboardData.getData("text").replace(/\r?\n/g, "\r");
    send(screen.current.bracketedPaste ? `\x1b[200~${text}\x1b[201~` : text);
  }

  const s = screen.current;
  return (
    <div
      className="terminal-content terminal-live"
      ref={area}
      onMouseUp={() => {
        if (!window.getSelection()?.toString()) input.current?.focus();
      }}
    >
      <span className="terminal-measure" ref={measure} aria-hidden="true">
        MMMMMMMMMM
      </span>
      {s.scrollback.map((r, i) => (
        <Row key={`h${i}`} cells={r} cursor={-1} />
      ))}
      {s.screen.map((r, i) => (
        <Row key={`t${i}`} cells={r} cursor={s.cursorVisible && i === s.cy && active ? s.cx : -1} />
      ))}
      {ended && <div className="terminal-end">{t("terminal.ended")}</div>}
      <textarea
        ref={input}
        className="terminal-input"
        aria-label={t("terminal.input")}
        autoCapitalize="off"
        autoComplete="off"
        spellCheck={false}
        onKeyDown={onKey}
        onInput={onInput}
        onCompositionEnd={(e) => {
          send(e.data);
          e.currentTarget.value = "";
        }}
        onPaste={onPaste}
      />
    </div>
  );
}
