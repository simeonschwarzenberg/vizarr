import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "vite";

const pythonDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(pythonDir, "..");
const outputDir = path.join(pythonDir, ".widget-dev");
const configFile = path.join(pythonDir, "vite.widget.config.js");
const host = "127.0.0.1";
const port = 10002;
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

let watcher;
let server;
let shuttingDown = false;
let healthy = false;
let readyResolve;
let readyReject;
const ready = new Promise((resolve, reject) => {
  readyResolve = resolve;
  readyReject = reject;
});

function logError(message, error) {
  console.error(`[widget:dev] ${message}`, error?.stack ?? error ?? "");
}

function isWithinOutput(filePath, outputPath) {
  const relativePath = path.relative(outputPath, filePath);
  return relativePath !== "" && relativePath !== ".." &&
    !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath);
}

async function serve(request, response) {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type");
  response.setHeader("Cache-Control", "no-store, max-age=0");

  if (request.method === "OPTIONS") {
    response.writeHead(204).end();
    return;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD, OPTIONS" }).end();
    return;
  }
  if (!healthy) {
    response.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" })
      .end("Widget bundle is rebuilding or the last build failed.");
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, `http://${host}`).pathname);
  } catch (error) {
    response.writeHead(400).end("Invalid request path.");
    return;
  }
  if (pathname === "/") pathname = "/widget.js";

  const outputPath = await realpath(outputDir);
  const candidate = path.resolve(outputPath, `.${pathname}`);
  if (!isWithinOutput(candidate, outputPath)) {
    response.writeHead(404).end("Not found.");
    return;
  }

  try {
    const filePath = await realpath(candidate);
    if (!isWithinOutput(filePath, outputPath) || !(await stat(filePath)).isFile()) {
      response.writeHead(404).end("Not found.");
      return;
    }

    response.setHeader(
      "Content-Type",
      mimeTypes[path.extname(filePath).toLowerCase()] ?? "application/octet-stream",
    );
    if (request.method === "HEAD") {
      response.writeHead(200).end();
      return;
    }
    response.writeHead(200);
    createReadStream(filePath).on("error", (error) => {
      logError("Unable to read a built asset.", error);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }).pipe(response);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") {
      response.writeHead(404).end("Not found.");
      return;
    }
    logError("Unable to serve a built asset.", error);
    response.writeHead(500).end("Unable to serve the requested asset.");
  }
}

async function startServer() {
  server = createServer((request, response) => {
    void serve(request, response).catch((error) => {
      logError("Unexpected server error.", error);
      if (!response.headersSent) response.writeHead(500);
      response.end("Unable to serve the requested asset.");
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      healthy = true;
      console.log(`[widget:dev] Ready: http://${host}:${port}/widget.js`);
      console.log("[widget:dev] Watching local widget and viewer source.");
      resolve();
    });
  });
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  healthy = false;
  const closeServer = server
    ? new Promise((resolve) => server.close(resolve))
    : Promise.resolve();
  const closeWatcher = watcher?.close() ?? Promise.resolve();
  await Promise.all([closeServer, closeWatcher]);
}

async function main() {
  watcher = await build({
    configFile,
    mode: "development",
    build: { watch: { clearScreen: false } },
  });
  watcher.on("event", (event) => {
    if (event.code === "BUNDLE_START") {
      healthy = false;
      console.log("[widget:dev] Building widget bundle...");
    } else if (event.code === "BUNDLE_END") {
      if (!server) {
        void startServer().then(readyResolve, readyReject);
      } else {
        healthy = true;
        console.log("[widget:dev] Widget bundle rebuilt successfully.");
      }
    } else if (event.code === "BUNDLE_ERROR") {
      healthy = false;
      logError("Widget build failed; the server will return HTTP 503.", event.error);
      if (!server) readyReject(event.error);
    }
  });

  await ready;
}

process.once("SIGINT", () => void shutdown().then(() => process.exit(0)));
process.once("SIGTERM", () => void shutdown().then(() => process.exit(0)));
process.once("uncaughtException", (error) => {
  logError("Fatal development server error.", error);
  void shutdown().finally(() => process.exit(1));
});
process.once("unhandledRejection", (error) => {
  logError("Fatal development server error.", error);
  void shutdown().finally(() => process.exit(1));
});

main().catch((error) => {
  logError("Could not start the widget development server.", error);
  void shutdown().finally(() => process.exit(1));
});
