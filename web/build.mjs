// Builds Alba's interface into web/dist (used by the ISO and the update package).
import { build } from "esbuild";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";

const dev = process.argv.includes("--dev");
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });
await build({
  entryPoints: ["src/main.tsx"],
  bundle: true,
  outdir: "dist",
  jsx: "automatic",
  minify: !dev,
  sourcemap: dev,
  target: ["chrome110"],
  loader: { ".svg": "file", ".png": "file" },
  external: ["./fonts/*", "./wallpapers/*"],
  define: { "process.env.NODE_ENV": dev ? '"development"' : '"production"' },
  logLevel: "info",
});
cpSync("public", "dist", { recursive: true });
// Inter (SIL Open Font License), the font of Alba's interface.
mkdirSync("dist/fonts", { recursive: true });
cpSync("fonts/InterVariable.woff2", "dist/fonts/InterVariable.woff2");
cpSync("fonts/Inter-LICENSE.txt", "dist/fonts/Inter-LICENSE.txt");

// Sleeve, the system's music player (github.com/paulocmarinho/sleeve).
// Its interface has no build step: copy src/web and swap its bridge for Alba's.
const sleeve = process.env.SLEEVE_DIR || "sleeve-src";
if (existsSync(`${sleeve}/src/web/app.js`)) {
  cpSync(`${sleeve}/src/web`, "dist/apps/sleeve", { recursive: true });
  cpSync("sleeve/bridge.js", "dist/apps/sleeve/bridge.js");
  rmSync("dist/apps/sleeve/demo.js", { force: true });
  // Sleeve's own page refers to its icon by this name (Sleeve is a separate project).
  cpSync(`${sleeve}/assets/marca/sleeve-icone.svg`, "dist/apps/sleeve/icone.svg");
  console.log("Sleeve included in dist/apps/sleeve");
} else {
  console.warn(`Warning: Sleeve not found in ${sleeve} (set SLEEVE_DIR). The music app will be unavailable.`);
}
