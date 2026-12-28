import { cpSync, mkdirSync, renameSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
// @ts-expect-error JS helper alongside the TS vite config
import { formatPublishedAt } from "./scripts/build-published-at.mjs";

const outDir = resolve("ios/YosemiteFlyover/WebBundle");

/** Drop the online Google Fonts import so the iOS bundle stays offline-first. */
function stripGoogleFonts(): Plugin {
  return {
    name: "ios:strip-google-fonts",
    transform(code, id) {
      if (!id.includes("styles.css")) return null;
      return {
        code: code.replace(
          /@import\s+url\(["']https:\/\/fonts\.googleapis\.com\/[^"']+["']\);\s*/g,
          "",
        ),
        map: null,
      };
    },
  };
}

/** Rename entry HTML and copy public/terrain into the iOS WebBundle. */
function finalizeIosBundle(): Plugin {
  return {
    name: "ios:finalize-bundle",
    closeBundle() {
      const builtHtml = resolve(outDir, "ios-index.html");
      const indexHtml = resolve(outDir, "index.html");
      if (existsSync(builtHtml)) {
        renameSync(builtHtml, indexHtml);
      }
      const dest = resolve(outDir, "terrain");
      mkdirSync(dest, { recursive: true });
      cpSync(resolve("public/terrain"), dest, { recursive: true });
    },
  };
}

export default defineConfig({
  base: "./",
  root: ".",
  publicDir: false,
  resolve: { tsconfigPaths: true },
  // Injected at build time so the iOS start screen shows when this bundle was built.
  define: {
    __APP_PUBLISHED_AT__: JSON.stringify(formatPublishedAt()),
  },
  plugins: [stripGoogleFonts(), react(), tailwindcss(), finalizeIosBundle()],
  build: {
    outDir,
    emptyOutDir: true,
    assetsDir: "assets",
    rollupOptions: {
      input: resolve("ios-index.html"),
    },
  },
});
