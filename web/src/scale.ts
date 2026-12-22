/**
 * Interface size (Settings › Appearance). It is Alba's own zoom, applied to the page: the
 * display engine stays 1:1 with the screen (fractional scaling in the compositor made the image
 * small and the mouse misaligned). Mouse coordinates arrive in screen pixels and must be divided
 * by the scale to become interface positions.
 */
let z = 1;

export function setScale(value: number) {
  // In the shell the engine itself applies the size (WebKit zoom), with coordinates already right.
  if (new URLSearchParams(location.search).get("shell") === "1") return;
  z = [1, 1.25, 1.5].includes(value) ? value : 1;
  document.documentElement.style.setProperty("zoom", String(z));
}

export const scale = () => z;
export const screenWidth = () => window.innerWidth / z;
export const screenHeight = () => window.innerHeight / z;
export const toCss = (screenPixels: number) => screenPixels / z;
