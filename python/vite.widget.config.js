import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const pythonDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(pythonDir, "..");
const appDir = path.join(rootDir, "sites", "app");
const requireFromApp = createRequire(path.join(appDir, "package.json"));
const widgetEntry = path.join(pythonDir, "src", "vizarr", "_widget.js");
const appPeerDependencies = [
  "@emotion/react",
  "@emotion/styled",
  "@mui/icons-material",
  "@mui/material",
  "react",
  "react-dom",
];

export default defineConfig({
  configFile: false,
  root: rootDir,
  base: "./",
  define: {
    "process.env.NODE_ENV": JSON.stringify("development"),
  },
  plugins: [
    react(),
    {
      name: "resolve-widget-peer-dependencies",
      enforce: "pre",
      resolveId(source) {
        if (
          appPeerDependencies.some(
            (dependency) => source === dependency || source.startsWith(`${dependency}/`),
          )
        ) {
          return requireFromApp.resolve(source);
        }
      },
    },
  ],
  resolve: {
    alias: [
      {
        find: "https://esm.sh/@biongff/vizarr?deps=react@18,react-dom@18",
        replacement: path.join(rootDir, "viewer", "src", "index.tsx"),
      },
      {
        find: "https://esm.sh/just-debounce-it@3",
        replacement: requireFromApp.resolve("just-debounce-it"),
      },
    ],
  },
  build: {
    outDir: path.join(pythonDir, ".widget-dev"),
    emptyOutDir: true,
    lib: {
      entry: widgetEntry,
      formats: ["es"],
      fileName: () => "widget.js",
    },
    rollupOptions: {
      output: {
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
});
