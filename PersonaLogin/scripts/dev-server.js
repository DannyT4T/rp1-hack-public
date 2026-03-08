#!/usr/bin/env node
import * as esbuild from "esbuild";
import { copyFileSync, mkdirSync, watch } from "fs";
import { createServer } from "http";
import { readFileSync } from "fs";
import { resolve, dirname, extname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const deployDir = resolve(root, "deploy");
const PORT = 8090;

const MIME_TYPES = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".map": "application/json",
  ".css": "text/css",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

mkdirSync(deployDir, { recursive: true });

function copyHtml() {
  copyFileSync(
    resolve(root, "src/html/index.html"),
    resolve(deployDir, "index.html")
  );
}

async function build() {
  copyHtml();
  try {
    await esbuild.build({
      entryPoints: [resolve(root, "src/index.ts")],
      bundle: true,
      format: "esm",
      target: "es2020",
      outfile: resolve(deployDir, "app.js"),
      sourcemap: true,
      minify: false,
      logLevel: "silent",
    });
    console.log(`[${new Date().toLocaleTimeString()}] Build OK`);
  } catch (err) {
    console.error(`[${new Date().toLocaleTimeString()}] Build FAILED:`, err.message);
  }
}

// Initial build
await build();

// File watcher
const srcDir = resolve(root, "src");
console.log(`[dev-server] Watching ${srcDir} for changes…`);

watch(srcDir, { recursive: true }, (event, filename) => {
  if (filename) {
    console.log(`[dev-server] Changed: ${filename}`);
    build();
  }
});

// Static file root directories (deploy first, then src/html as fallback)
const htmlDir = resolve(root, "src/html");

// HTTP server
const server = createServer((req, res) => {
  let urlPath = req.url ?? "/";
  if (urlPath === "/") urlPath = "/index.html";

  const ext = extname(urlPath);
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";

  // Try deploy/ first, then fall back to src/html/ (for vendor files etc.)
  const deployPath = resolve(deployDir, urlPath.slice(1));
  const htmlPath = resolve(htmlDir, urlPath.slice(1));

  let content;
  try {
    content = readFileSync(deployPath);
  } catch {
    try {
      content = readFileSync(htmlPath);
    } catch {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }
  }

  res.writeHead(200, {
    "Content-Type": contentType,
    "Cache-Control": "no-cache",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(content);
});

server.listen(PORT, () => {
  console.log(`[dev-server] Listening on http://localhost:${PORT}`);
});
