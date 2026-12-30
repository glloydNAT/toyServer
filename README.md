# Toy Polyglot OS Server

A minimal, zero-dependency Node.js server for hosting local **PNG + HTML + ZIP** polyglot operating systems (such as `polygotOS`).

It binds to `127.0.0.1:8765` only (not exposed to the network) and serves:
- **`/`** — Gallery UI showing all discovered `.png` cover images.
- **`/<APP>`** (and `/<APP>.html`) — The exact unmodified bytes of `<APP>.png` served from memory with `Content-Type: text/html; charset=utf-8` and `Content-Disposition: inline; filename="<APP>.html"`.
- **`/covers/<APP>.png`** — The same cover image served with `Content-Type: image/png`.
- **`/api/apps`** — JSON list of discovered polyglot OS images and configured directories.

Multiple OSes can be open and running simultaneously in separate browser tabs.

## Starting

```bash
npm start
# or
node server.js
```

Then open <http://localhost:8765>.

## Adding Polyglot OS Images

1. **Drop files in `./apps/`**, e.g. `apps/my-os.png` → served at `http://localhost:8765/my-os`.
2. **Or add extra directories** in `config.json`:

```json
{
  "host": "127.0.0.1",
  "port": 8765,
  "dirs": [
    "./apps",
    "../../_meta/polygotOS/dist"
  ]
}
```

You can also pass extra directories with the `TOYSERVER_DIRS` environment variable (colon-separated on macOS/Linux), or override `PORT` and `HOST`.

If the same `<APP>` slug exists in multiple directories, the first directory in `dirs` wins (`./apps` overrides external folders).
