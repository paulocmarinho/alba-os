// Alba's terminal emulator (a VT100/xterm subset good enough for bash, ls, nano and simple htop).

export type Style = {
  fg: string | null;
  bg: string | null;
  bold: boolean;
  inverse: boolean;
  underline: boolean;
  faint: boolean;
};

export type Cell = { c: string; e: Style };

const DEFAULT_STYLE: Style = { fg: null, bg: null, bold: false, inverse: false, underline: false, faint: false };

const PALETTE = [
  "#1d2b2e", "#e06c75", "#7fd0a0", "#e9c46a", "#6fa8dc", "#c792ea", "#5fc9bd", "#d8e6e2",
  "#4e6266", "#ff8a92", "#9ff0bf", "#ffd98a", "#93c2f0", "#ddb2ff", "#86e5d8", "#ffffff",
];

function color256(n: number): string {
  if (n < 16) return PALETTE[n];
  if (n < 232) {
    const i = n - 16;
    const v = [0, 95, 135, 175, 215, 255];
    return `rgb(${v[Math.floor(i / 36)]},${v[Math.floor(i / 6) % 6]},${v[i % 6]})`;
  }
  const g = 8 + (n - 232) * 10;
  return `rgb(${g},${g},${g})`;
}

const SCROLLBACK_LIMIT = 2000;

export class TerminalScreen {
  cols: number;
  rows: number;
  screen: Cell[][] = [];
  scrollback: Cell[][] = [];
  cx = 0;
  cy = 0;
  cursorVisible = true;
  applicationCursor = false; // DECCKM: arrow keys send ESC O A
  bracketedPaste = false;
  private style: Style = { ...DEFAULT_STYLE };
  private wrapPending = false;
  private scrollTop = 0;
  private scrollBottom = 0;
  private saved = { x: 0, y: 0, e: { ...DEFAULT_STYLE } };
  private mainScreen: { screen: Cell[][]; cx: number; cy: number } | null = null;
  private state: "normal" | "esc" | "csi" | "osc" | "charset" = "normal";
  private params = "";
  private osc = "";
  reply: (data: string) => void = () => {};

  constructor(cols = 80, rows = 24) {
    this.cols = cols;
    this.rows = rows;
    this.screen = Array.from({ length: rows }, () => this.emptyRow());
    this.scrollBottom = rows - 1;
  }

  private emptyCell(): Cell {
    return { c: " ", e: { ...DEFAULT_STYLE, bg: this.style.bg } };
  }

  private emptyRow(): Cell[] {
    return Array.from({ length: this.cols }, () => ({ c: " ", e: DEFAULT_STYLE }));
  }

  resize(cols: number, rows: number) {
    cols = Math.max(10, cols);
    rows = Math.max(4, rows);
    if (cols === this.cols && rows === this.rows) return;
    const fit = (l: Cell[]) =>
      l.length >= cols ? l.slice(0, cols) : l.concat(Array.from({ length: cols - l.length }, () => ({ c: " ", e: DEFAULT_STYLE })));
    this.screen = this.screen.map(fit);
    this.scrollback = this.scrollback.map(fit);
    while (this.screen.length > rows) {
      if (this.cy > 0) {
        const l = this.screen.shift()!;
        if (!this.mainScreen) this.scrollback.push(l);
        this.cy--;
      } else {
        this.screen.pop();
      }
    }
    while (this.screen.length < rows) {
      const restored = !this.mainScreen ? this.scrollback.pop() : undefined;
      if (restored) {
        this.screen.unshift(fit(restored));
        this.cy++;
      } else {
        this.screen.push(Array.from({ length: cols }, () => ({ c: " ", e: DEFAULT_STYLE })));
      }
    }
    this.cols = cols;
    this.rows = rows;
    this.scrollTop = 0;
    this.scrollBottom = rows - 1;
    this.cx = Math.min(this.cx, cols - 1);
    this.cy = Math.min(this.cy, rows - 1);
  }

  write(data: string) {
    for (const ch of data) this.process(ch);
  }

  private process(ch: string) {
    const code = ch.codePointAt(0)!;
    switch (this.state) {
      case "normal":
        if (code === 0x1b) {
          this.state = "esc";
        } else if (code < 0x20 || code === 0x7f) {
          this.control(code);
        } else {
          this.print(ch);
        }
        return;
      case "esc":
        this.escape(ch);
        return;
      case "csi":
        if ((code >= 0x30 && code <= 0x3f) || code === 0x20) {
          this.params += ch;
        } else if (code >= 0x40 && code <= 0x7e) {
          this.state = "normal";
          this.csi(ch, this.params);
          this.params = "";
        } else if (code === 0x1b) {
          this.state = "esc";
          this.params = "";
        }
        return;
      case "osc":
        if (code === 0x07) {
          this.state = "normal";
          this.osc = "";
        } else if (code === 0x1b) {
          this.state = "esc"; // ESC \ ends the OSC
          this.osc = "";
        } else if (this.osc.length < 512) {
          this.osc += ch;
        }
        return;
      case "charset":
        this.state = "normal";
        return;
    }
  }

  private control(code: number) {
    switch (code) {
      case 0x07:
        break;
      case 0x08:
        if (this.cx > 0) this.cx--;
        this.wrapPending = false;
        break;
      case 0x09:
        this.cx = Math.min(this.cols - 1, (Math.floor(this.cx / 8) + 1) * 8);
        break;
      case 0x0a:
      case 0x0b:
      case 0x0c:
        this.lineFeed();
        break;
      case 0x0d:
        this.cx = 0;
        this.wrapPending = false;
        break;
    }
  }

  private escape(ch: string) {
    this.state = "normal";
    switch (ch) {
      case "[":
        this.state = "csi";
        this.params = "";
        break;
      case "]":
        this.state = "osc";
        this.osc = "";
        break;
      case "(":
      case ")":
      case "*":
      case "+":
        this.state = "charset";
        break;
      case "7":
        this.saved = { x: this.cx, y: this.cy, e: { ...this.style } };
        break;
      case "8":
        this.cx = this.saved.x;
        this.cy = this.saved.y;
        this.style = { ...this.saved.e };
        break;
      case "D":
        this.lineFeed();
        break;
      case "E":
        this.cx = 0;
        this.lineFeed();
        break;
      case "M":
        if (this.cy === this.scrollTop) this.scrollDown(1);
        else if (this.cy > 0) this.cy--;
        break;
      case "c":
        this.reset();
        break;
      case "=":
      case ">":
      case "\\":
        break;
    }
  }

  private reset() {
    this.style = { ...DEFAULT_STYLE };
    this.screen = Array.from({ length: this.rows }, () => this.emptyRow());
    this.cx = 0;
    this.cy = 0;
    this.scrollTop = 0;
    this.scrollBottom = this.rows - 1;
    this.cursorVisible = true;
    this.applicationCursor = false;
  }

  private print(ch: string) {
    if (this.wrapPending) {
      this.cx = 0;
      this.lineFeed();
      this.wrapPending = false;
    }
    this.screen[this.cy][this.cx] = { c: ch, e: { ...this.style } };
    if (this.cx === this.cols - 1) {
      this.wrapPending = true;
    } else {
      this.cx++;
    }
  }

  private lineFeed() {
    this.wrapPending = false;
    if (this.cy === this.scrollBottom) {
      this.scrollUp(1);
    } else if (this.cy < this.rows - 1) {
      this.cy++;
    }
  }

  private scrollUp(n: number) {
    for (let i = 0; i < n; i++) {
      const removed = this.screen.splice(this.scrollTop, 1)[0];
      if (this.scrollTop === 0 && !this.mainScreen) {
        this.scrollback.push(removed);
        if (this.scrollback.length > SCROLLBACK_LIMIT) this.scrollback.shift();
      }
      this.screen.splice(this.scrollBottom, 0, Array.from({ length: this.cols }, () => this.emptyCell()));
    }
  }

  private scrollDown(n: number) {
    for (let i = 0; i < n; i++) {
      this.screen.splice(this.scrollBottom, 1);
      this.screen.splice(this.scrollTop, 0, Array.from({ length: this.cols }, () => this.emptyCell()));
    }
  }

  private clearLine(y: number, from: number, to: number) {
    for (let x = Math.max(0, from); x <= Math.min(this.cols - 1, to); x++) this.screen[y][x] = this.emptyCell();
  }

  private csi(finalChar: string, raw: string) {
    const isPrivate = raw.startsWith("?");
    const nums = (isPrivate ? raw.slice(1) : raw).replace(/[ >=!]/g, "").split(";").map((p) => (p === "" ? NaN : parseInt(p, 10)));
    const n = (i: number, padrao = 1) => (Number.isNaN(nums[i]) || nums[i] === undefined || nums[i] === 0 ? padrao : nums[i]);
    this.wrapPending = false;
    switch (finalChar) {
      case "A":
        this.cy = Math.max(this.cy < this.scrollTop ? 0 : this.scrollTop, this.cy - n(0));
        break;
      case "B":
        this.cy = Math.min(this.cy > this.scrollBottom ? this.rows - 1 : this.scrollBottom, this.cy + n(0));
        break;
      case "C":
        this.cx = Math.min(this.cols - 1, this.cx + n(0));
        break;
      case "D":
        this.cx = Math.max(0, this.cx - n(0));
        break;
      case "E":
        this.cx = 0;
        this.cy = Math.min(this.rows - 1, this.cy + n(0));
        break;
      case "F":
        this.cx = 0;
        this.cy = Math.max(0, this.cy - n(0));
        break;
      case "G":
      case "`":
        this.cx = Math.min(this.cols - 1, n(0) - 1);
        break;
      case "d":
        this.cy = Math.min(this.rows - 1, n(0) - 1);
        break;
      case "H":
      case "f":
        this.cy = Math.min(this.rows - 1, n(0) - 1);
        this.cx = Math.min(this.cols - 1, n(1) - 1);
        break;
      case "J": {
        const mode = Number.isNaN(nums[0]) ? 0 : nums[0];
        if (mode === 0) {
          this.clearLine(this.cy, this.cx, this.cols - 1);
          for (let y = this.cy + 1; y < this.rows; y++) this.clearLine(y, 0, this.cols - 1);
        } else if (mode === 1) {
          this.clearLine(this.cy, 0, this.cx);
          for (let y = 0; y < this.cy; y++) this.clearLine(y, 0, this.cols - 1);
        } else {
          for (let y = 0; y < this.rows; y++) this.clearLine(y, 0, this.cols - 1);
          if (mode === 3) this.scrollback = [];
        }
        break;
      }
      case "K": {
        const mode = Number.isNaN(nums[0]) ? 0 : nums[0];
        if (mode === 0) this.clearLine(this.cy, this.cx, this.cols - 1);
        else if (mode === 1) this.clearLine(this.cy, 0, this.cx);
        else this.clearLine(this.cy, 0, this.cols - 1);
        break;
      }
      case "X":
        this.clearLine(this.cy, this.cx, this.cx + n(0) - 1);
        break;
      case "P": {
        const row = this.screen[this.cy];
        row.splice(this.cx, Math.min(n(0), this.cols - this.cx));
        while (row.length < this.cols) row.push(this.emptyCell());
        break;
      }
      case "@": {
        const row = this.screen[this.cy];
        for (let i = 0; i < n(0); i++) row.splice(this.cx, 0, this.emptyCell());
        row.length = this.cols;
        break;
      }
      case "L":
        if (this.cy >= this.scrollTop && this.cy <= this.scrollBottom) {
          for (let i = 0; i < n(0); i++) {
            this.screen.splice(this.scrollBottom, 1);
            this.screen.splice(this.cy, 0, Array.from({ length: this.cols }, () => this.emptyCell()));
          }
        }
        break;
      case "M":
        if (this.cy >= this.scrollTop && this.cy <= this.scrollBottom) {
          for (let i = 0; i < n(0); i++) {
            this.screen.splice(this.cy, 1);
            this.screen.splice(this.scrollBottom, 0, Array.from({ length: this.cols }, () => this.emptyCell()));
          }
        }
        break;
      case "S":
        this.scrollUp(n(0));
        break;
      case "T":
        this.scrollDown(n(0));
        break;
      case "r":
        this.scrollTop = Math.max(0, n(0) - 1);
        this.scrollBottom = Math.min(this.rows - 1, n(1, this.rows) - 1);
        if (this.scrollBottom <= this.scrollTop) {
          this.scrollTop = 0;
          this.scrollBottom = this.rows - 1;
        }
        this.cx = 0;
        this.cy = 0;
        break;
      case "s":
        this.saved = { x: this.cx, y: this.cy, e: { ...this.style } };
        break;
      case "u":
        this.cx = this.saved.x;
        this.cy = this.saved.y;
        break;
      case "m":
        this.sgr(nums);
        break;
      case "n":
        if (nums[0] === 6) this.reply(`\x1b[${this.cy + 1};${this.cx + 1}R`);
        else if (nums[0] === 5) this.reply("\x1b[0n");
        break;
      case "c":
        if (!isPrivate) this.reply("\x1b[?1;2c");
        break;
      case "h":
      case "l": {
        const enable = finalChar === "h";
        if (isPrivate) {
          for (const m of nums) {
            if (m === 1) this.applicationCursor = enable;
            else if (m === 25) this.cursorVisible = enable;
            else if (m === 2004) this.bracketedPaste = enable;
            else if (m === 1049 || m === 47 || m === 1047) this.alternateScreen(enable);
          }
        }
        break;
      }
    }
  }

  private alternateScreen(enable: boolean) {
    if (enable && !this.mainScreen) {
      this.mainScreen = { screen: this.screen, cx: this.cx, cy: this.cy };
      this.screen = Array.from({ length: this.rows }, () => this.emptyRow());
      this.cx = 0;
      this.cy = 0;
    } else if (!enable && this.mainScreen) {
      this.screen = this.mainScreen.screen;
      this.cx = this.mainScreen.cx;
      this.cy = this.mainScreen.cy;
      this.mainScreen = null;
      this.scrollTop = 0;
      this.scrollBottom = this.rows - 1;
    }
  }

  private sgr(nums: number[]) {
    if (nums.length === 0 || (nums.length === 1 && Number.isNaN(nums[0]))) {
      this.style = { ...DEFAULT_STYLE };
      return;
    }
    for (let i = 0; i < nums.length; i++) {
      const p = Number.isNaN(nums[i]) ? 0 : nums[i];
      if (p === 0) this.style = { ...DEFAULT_STYLE };
      else if (p === 1) this.style.bold = true;
      else if (p === 2) this.style.faint = true;
      else if (p === 4) this.style.underline = true;
      else if (p === 7) this.style.inverse = true;
      else if (p === 22) {
        this.style.bold = false;
        this.style.faint = false;
      } else if (p === 24) this.style.underline = false;
      else if (p === 27) this.style.inverse = false;
      else if (p >= 30 && p <= 37) this.style.fg = PALETTE[p - 30];
      else if (p === 39) this.style.fg = null;
      else if (p >= 40 && p <= 47) this.style.bg = PALETTE[p - 40];
      else if (p === 49) this.style.bg = null;
      else if (p >= 90 && p <= 97) this.style.fg = PALETTE[p - 90 + 8];
      else if (p >= 100 && p <= 107) this.style.bg = PALETTE[p - 100 + 8];
      else if (p === 38 || p === 48) {
        let color: string | null = null;
        if (nums[i + 1] === 5) {
          color = color256(nums[i + 2] ?? 0);
          i += 2;
        } else if (nums[i + 1] === 2) {
          color = `rgb(${nums[i + 2] ?? 0},${nums[i + 3] ?? 0},${nums[i + 4] ?? 0})`;
          i += 4;
        }
        if (p === 38) this.style.fg = color;
        else this.style.bg = color;
      }
    }
  }

  /** Special keys as the terminal program expects to receive them. */
  keySequence(e: { key: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): string | null {
    const app = this.applicationCursor;
    const setas: Record<string, string> = { ArrowUp: "A", ArrowDown: "B", ArrowRight: "C", ArrowLeft: "D" };
    if (setas[e.key]) return (app ? "\x1bO" : "\x1b[") + setas[e.key];
    const keyMap: Record<string, string> = {
      Enter: "\r",
      Backspace: "\x7f",
      Tab: "\t",
      Escape: "\x1b",
      Home: "\x1b[H",
      End: "\x1b[F",
      Delete: "\x1b[3~",
      Insert: "\x1b[2~",
      PageUp: "\x1b[5~",
      PageDown: "\x1b[6~",
      F1: "\x1bOP",
      F2: "\x1bOQ",
      F3: "\x1bOR",
      F4: "\x1bOS",
      F5: "\x1b[15~",
      F6: "\x1b[17~",
      F7: "\x1b[18~",
      F8: "\x1b[19~",
      F9: "\x1b[20~",
      F10: "\x1b[21~",
      F11: "\x1b[23~",
      F12: "\x1b[24~",
    };
    if (e.key === "Tab" && e.shiftKey) return "\x1b[Z";
    if (keyMap[e.key]) return keyMap[e.key];
    if (e.ctrlKey && !e.altKey && e.key.length === 1) {
      const k = e.key.toLowerCase();
      if (k >= "a" && k <= "z") return String.fromCharCode(k.charCodeAt(0) - 96);
      if (k === "[") return "\x1b";
      if (k === "\\") return "\x1c";
      if (k === "]") return "\x1d";
      if (k === " ") return "\x00";
    }
    if (e.altKey && !e.ctrlKey && e.key.length === 1) return "\x1b" + e.key;
    return null;
  }
}
