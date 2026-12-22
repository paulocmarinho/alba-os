/**
 * Make the display engine invisible: no browser menu, zoom, reload, print, find in page, page
 * back, image dragging or selecting the interface. Only the browser actions are blocked — apps
 * (e.g. Terminal) still receive the keys.
 */
const CTRL_KEYS = new Set(["r", "p", "s", "f", "g", "h", "j", "d", "o", "u", "=", "+", "-", "_", "0"]);
const PLAIN_KEYS = new Set(["F1", "F3", "F5", "F6", "F7", "F10", "F11", "F12", "BrowserBack", "BrowserForward", "BrowserRefresh", "BrowserHome", "BrowserSearch"]);

function isEditable(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
}

export function hardenBrowser() {
  window.addEventListener(
    "keydown",
    (e) => {
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (PLAIN_KEYS.has(e.key)) e.preventDefault();
      else if ((e.ctrlKey || e.metaKey) && CTRL_KEYS.has(k)) e.preventDefault();
      else if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home")) e.preventDefault();
      else if (e.key === "Backspace" && !isEditable(e.target)) e.preventDefault();
    },
    { capture: true },
  );

  // The browser's context menu never shows; Alba's own menus keep working.
  window.addEventListener("contextmenu", (e) => e.preventDefault());
  // Zoom with Ctrl + wheel and pinch gestures.
  window.addEventListener("wheel", (e) => e.ctrlKey && e.preventDefault(), { passive: false });
  for (const ev of ["gesturestart", "gesturechange"]) window.addEventListener(ev, (e) => e.preventDefault());
  // Dragging images/links out, dropping files that would open another page.
  window.addEventListener("dragstart", (e) => {
    const el = e.target as HTMLElement;
    if (el.tagName === "IMG" || el.tagName === "A") e.preventDefault();
  });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => e.preventDefault());
  // Mouse side buttons (back/forward).
  window.addEventListener("mouseup", (e) => (e.button === 3 || e.button === 4) && e.preventDefault());
  history.pushState(null, "", location.href);
  window.addEventListener("popstate", () => history.pushState(null, "", location.href));
  // No field asks the browser to remember anything.
  const disableAutofill = (root: ParentNode) => {
    root.querySelectorAll?.("input, textarea").forEach((el) => {
      const field = el as HTMLInputElement;
      if (!field.hasAttribute("autocomplete")) field.setAttribute("autocomplete", field.type === "password" ? "new-password" : "off");
      field.setAttribute("spellcheck", "false");
      field.setAttribute("autocorrect", "off");
      field.setAttribute("autocapitalize", "off");
      field.setAttribute("data-form-type", "other");
    });
  };
  disableAutofill(document);
  new MutationObserver((changes) => {
    for (const m of changes) m.addedNodes.forEach((n) => n.nodeType === 1 && disableAutofill(n as Element));
  }).observe(document.body, { childList: true, subtree: true });
}
