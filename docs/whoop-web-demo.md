# Whoop Whoop web demo (try-it link)

The read-only Whoop Whoop arbitrator workbench over the synthetic Aldermere
case (*Aldermere Components Ltd v Vostrel Automation GmbH*), in a browser,
with no login and no browser persistence. The desktop app and the original
Morrow shell are unaffected (same entry, lazy chunks).

## Build and serve

```sh
npm run build:whoop-web   # VITE_WHOOP_SHELL=1, typecheck + vite build
# serve dist/ from any static host; base is './', so a sub-path works.
# No SPA rewrite needed: there is no client routing.
```

Without `VITE_WHOOP_SHELL=1` the web build is the old shell and shows the
"Morrow is a desktop app" page, as before. On desktop (Tauri) the flag
only switches the shell over the real local vault folder; the web seed
path is taken only when there is no desktop vault.

Optional AI configuration is build-time env, never a bundled key:

- `VITE_WHOOP_CLOUD_ENDPOINT` / `VITE_WHOOP_CLOUD_MODEL` — Demo mode
  cloud endpoint (OpenAI-compatible, `https://` required for L1+ data).
  Unconfigured, Demo answers are a labelled local retrieval extract, not
  a model answer. Any credential belongs to that endpoint's own
  deployment (auth + rate limit there).
- `VITE_WHOOP_OLLAMA_ENDPOINT` / `VITE_WHOOP_OLLAMA_MODEL` — Local mode
  (desktop only; hidden/locked in the read-only web demo), default
  `http://localhost:11434` / `openbmb/minicpm5-2b:2b`.

## How the demo data works

- Every visit loads `src/shell/seed-vault.json` (54 files, synthetic,
  CC BY 4.0; regenerate with `npm run seed:aldermere`) into an in-memory
  `MemoryVault` parsed by the real Morrow engine (`VaultRepository` +
  `WorkspaceSession`). Page ids are deterministic (`seed-1..N`), so a
  refresh always reproduces the exact same read-only workspace.
- Seeding writes disclosure entry #1 (`system` / `demo.seed`) into the
  in-memory, append-only SHA-256 hash-chained disclosure log.
- Editing, file creation/rename/move/trash, canvas creation/rename,
  tracked revisions, tribunal note saving, AI mode switching, and demo
  clock editing are disabled in read-only web demo mode (`webDemo: { readOnly: true }`).
- There is no IndexedDB vault write and no Reset button — refreshing the
  tab resets the session cleanly.

## Size (measured 2026-12-28, whoop build)

| What | Size on disk |
| --- | ---: |
| `dist/assets/` (entry + Shell + webDemo/seed + lazy chunks + CSS) | **14 MB** |
| `dist/emoji/` (3,391 Fluent 3D `.webp` files, on-demand) | **24 MB** |
| `dist/pdfjs/` (cmaps, standard fonts, wasm, on-demand) | **3.8 MB** |
| Whole `dist/` | **42 MB** |

`dist/emoji/` and `dist/pdfjs/` are on-demand assets, not first-screen
downloads. The synthetic Aldermere case has no PDFs or emoji pages, so a
static deploy with tight file-count or upload limits may strip both
folders (`rm -rf dist/emoji dist/pdfjs`), at the cost of emoji picker
images or PDF viewing returning 404 if ever invoked.

## Known limits and unverified items

- **Cloud AI generation unverified**: no endpoint/key in this
  environment. Demo without an endpoint is the labelled retrieval
  extract; with one, the request/response path is unit-tested with a
  fake fetch only.
- **Ollama generation unverified**: local mode is locked off in the
  read-only web demo; desktop Ollama paths are tested against mocked
  endpoints only.
- **Disclosure export**: downloads `Disclosure Log.md` via browser blob
  download.
- **UI preferences in `localStorage`**: while the synthetic case vault
  and disclosure log stay strictly in memory, minor UI layout preferences
  (rail width, appearance, panel state) may still be remembered in
  `localStorage`.
- **Favicon**: still shares Morrow's `public/icon.svg`; `<title>` and
  `<meta name="description">` are switched to Whoop Whoop at build time
  when `VITE_WHOOP_SHELL=1`.
