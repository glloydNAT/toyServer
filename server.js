"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const ROOT_DIR = __dirname;
const CONFIG_PATH = path.join(ROOT_DIR, "config.json");
const GALLERY_HTML_PATH = path.join(ROOT_DIR, "public", "index.html");

function loadConfig() {
  const defaults = {
    host: "127.0.0.1",
    port: 8765,
    dirs: ["./apps"],
  };

  let fileCfg = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    } catch (err) {
      console.error(`Failed to parse ${CONFIG_PATH}: ${err.message}`);
    }
  }

  const host = process.env.HOST || fileCfg.host || defaults.host;
  const port = Number(process.env.PORT || fileCfg.port || defaults.port);

  const envDirs = process.env.TOYSERVER_DIRS
    ? process.env.TOYSERVER_DIRS.split(path.delimiter).map((s) => s.trim()).filter(Boolean)
    : [];

  const configDirs = Array.isArray(fileCfg.dirs) ? fileCfg.dirs : defaults.dirs;
  const rawDirs = [...configDirs, ...envDirs];

  // Resolve relative to ROOT_DIR and deduplicate
  const seen = new Set();
  const dirs = [];
  for (const d of rawDirs) {
    const resolved = path.resolve(ROOT_DIR, d);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      dirs.push(resolved);
    }
  }

  return { host, port, dirs };
}

const config = loadConfig();

// In-memory byte cache keyed by absolute file path: { mtimeMs, size, buffer }
const fileCache = new Map();

function readFileCached(filePath, stat) {
  const cached = fileCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.buffer;
  }
  const buffer = fs.readFileSync(filePath);
  fileCache.set(filePath, {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    buffer,
  });
  return buffer;
}

function discoverApps() {
  const apps = new Map(); // slug -> metadata
  const activePaths = new Set();

  for (const dir of config.dirs) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code !== "ENOENT") {
        console.warn(`Skipping directory ${dir}: ${err.message}`);
      }
      continue;
    }

    for (const entry of entries) {
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      if (path.extname(entry.name).toLowerCase() !== ".png") continue;

      const filePath = path.join(dir, entry.name);
      let stat;
      try {
        stat = fs.statSync(filePath);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;

      const slug = path.basename(entry.name, path.extname(entry.name));
      if (!slug || apps.has(slug)) continue; // first directory wins

      activePaths.add(filePath);
      const encodedSlug = encodeURIComponent(slug);

      apps.set(slug, {
        name: slug,
        virtualFileName: `${slug}.html`,
        fileName: entry.name,
        filePath,
        sourceDir: dir,
        size: stat.size,
        mtime: stat.mtime.toISOString(),
        mtimeMs: stat.mtimeMs,
        url: `/${encodedSlug}`,
        coverUrl: `/covers/${encodedSlug}.png`,
      });
    }
  }

  // Prune stale cache entries for removed files
  for (const cachedPath of fileCache.keys()) {
    if (!activePaths.has(cachedPath)) {
      fileCache.delete(cachedPath);
    }
  }

  return Array.from(apps.values()).sort((a, b) => a.name.localeCompare(b.name));
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload, null, 2), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function sendText(res, status, message) {
  const body = Buffer.from(message, "utf8");
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": body.length,
  });
  res.end(body);
}

function serveGallery(req, res) {
  try {
    const html = fs.readFileSync(GALLERY_HTML_PATH);
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": html.length,
      "Cache-Control": "no-cache",
    });
    if (req.method === "HEAD") return res.end();
    res.end(html);
  } catch (err) {
    sendText(res, 500, `Failed to load gallery page: ${err.message}\n`);
  }
}

function servePolyglot(req, res, app, asHtml) {
  try {
    const stat = fs.statSync(app.filePath);
    const buf = readFileCached(app.filePath, stat);

    const headers = {
      "Content-Length": buf.length,
      "Cache-Control": "no-cache",
      "X-Polyglot-Source": app.fileName,
    };

    if (asHtml) {
      // Rename to .html in memory and serve the exact unmodified polyglot bytes
      // so fetch(location.href) extracts the trailing ZIP payload intact.
      headers["Content-Type"] = "text/html; charset=utf-8";
      headers["Content-Disposition"] = `inline; filename="${app.virtualFileName}"`;
    } else {
      headers["Content-Type"] = "image/png";
      headers["Content-Disposition"] = `inline; filename="${app.fileName}"`;
    }

    res.writeHead(200, headers);
    if (req.method === "HEAD") return res.end();
    res.end(buf);
  } catch (err) {
    sendText(res, 500, `Failed to read ${app.fileName}: ${err.message}\n`);
  }
}

const server = http.createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return sendText(res, 405, "Method Not Allowed\n");
  }

  let pathname;
  try {
    const reqUrl = new URL(req.url, `http://${req.headers.host || `${config.host}:${config.port}`}`);
    pathname = decodeURIComponent(reqUrl.pathname);
  } catch {
    return sendText(res, 400, "Bad Request\n");
  }

  // Gallery root
  if (pathname === "/" || pathname === "/index.html") {
    return serveGallery(req, res);
  }

  if (pathname === "/favicon.ico") {
    res.writeHead(204);
    return res.end();
  }

  const apps = discoverApps();
  const byName = new Map(apps.map((a) => [a.name, a]));

  // API listing
  if (pathname === "/api/apps") {
    const publicApps = apps.map(({ filePath, mtimeMs, ...rest }) => rest);
    return sendJson(res, 200, {
      dirs: config.dirs,
      count: publicApps.length,
      apps: publicApps,
    });
  }

  // Cover PNG image route: /covers/<APP>.png
  if (pathname.startsWith("/covers/")) {
    const rest = pathname.slice("/covers/".length);
    if (!rest.includes("/") && rest.toLowerCase().endsWith(".png")) {
      const slug = rest.slice(0, -4);
      const app = byName.get(slug);
      if (app) {
        return servePolyglot(req, res, app, false);
      }
    }
    return sendText(res, 404, "Cover image not found\n");
  }

  // Polyglot OS HTML route: /<APP> (or /<APP>.html alias)
  const trimmed = pathname.slice(1).replace(/\/+$/, "");
  if (trimmed && !trimmed.includes("/")) {
    let app = byName.get(trimmed);
    if (!app && trimmed.toLowerCase().endsWith(".html")) {
      app = byName.get(trimmed.slice(0, -5));
    }
    if (app) {
      return servePolyglot(req, res, app, true);
    }
  }

  return sendText(res, 404, "Not Found\n");
});

server.listen(config.port, config.host, () => {
  const apps = discoverApps();
  console.log(`Toy Polyglot OS Server listening at http://localhost:${config.port}/ (bound to ${config.host})`);
  console.log("Scanning directories:");
  for (const dir of config.dirs) {
    const exists = fs.existsSync(dir);
    console.log(`  - ${dir}${exists ? "" : " (not found)"}`);
  }
  console.log(`Discovered ${apps.length} polyglot OS image(s):`);
  for (const app of apps) {
    console.log(`  - ${app.name} -> http://localhost:${config.port}${app.url} (${app.size.toLocaleString()} B)`);
  }
});
