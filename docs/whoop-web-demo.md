# Whoop Whoop web demo (try-it link)

The five-screen Whoop Whoop shell over the synthetic Aldermere case, in a
browser, no login. This is the Day 5 build of the one-week plan; the
desktop app and the old shell are unaffected (same entry, lazy chunks).

## Build and serve

```sh
npm run build:whoop-web   # VITE_WHOOP_SHELL=1, typecheck + vite + mcp
# serve dist/ from any static host; base is './', so a sub-path works.
# No SPA rewrite needed: there is no client routing.
```

Without `VITE_WHOOP_SHELL=1` the web build is the old shell and shows the
"Morrow is a desktop app" page, as before. On desktop (Tauri) the flag
only switches the shell over the real vault folder; the web seed path is
taken only when there is no desktop vault.

Optional AI configuration is build-time env, never a bundled key:

- `VITE_WHOOP_CLOUD_ENDPOINT` / `VITE_WHOOP_CLOUD_MODEL` — Demo mode
  cloud endpoint (OpenAI-compatible). Unconfigured, Demo answers are a
  labelled local retrieval extract, not a model answer. Any credential
  belongs to that endpoint's own deployment (auth + rate limit there).
- `VITE_WHOOP_OLLAMA_ENDPOINT` / `VITE_WHOOP_OLLAMA_MODEL` — Local mode,
  default `http://localhost:11434` / `llama3.1`, i.e. the visitor's own
  machine.

## How the demo data works

- First visit: `src/shell/seed-vault.json` (54 files, synthetic, CC BY
  4.0; regenerate with `npm run seed:aldermere`) is parsed by the engine
  itself and written to IndexedDB database `whoop-aldermere-demo`.
  Page ids are deterministic, so a reset reproduces the same workspace.
- Later visits reopen that database: edits and the append-only,
  hash-chained disclosure log (IndexedDB meta store) survive refresh.
  Seeding itself is disclosure entry #1 (`system` / `demo.seed`).
- **Reset demo** (top bar, web only) deletes the database after a
  confirm that says edits and the demo disclosure log will be deleted,
  then reloads and reseeds. The desktop shell has no reset.
- If IndexedDB is unavailable (blocked storage, some private modes,
  some iframe embeds), the demo opens over an in-memory vault and the
  top bar says edits last only until the tab closes.
- An already-seeded browser is never auto-upgraded to a newer seed
  (that would wipe edits); the seed version is recorded in the
  `whoop-seed.json` meta entry, and Reset is the upgrade path.

## Size (measured 2026-12-16, whoop build)

| What | Raw | Gzip |
| --- | ---: | ---: |
| First screen (entry + Shell + webDemo/seed + workspace static closure + CSS, 26 files) | 1,236,382 B | **384,163 B** |
| Canvas screen, extra lazy chunks | 249,337 B | 81,051 B |
| First document open (PageEditor etc.), extra | 1,524,258 B | 473,085 B |
| Whole `dist/` | 33.8 MB | — |

First screen is under the 600 kB gzip target. Biggest first-screen items:
i18n dictionaries (all four locales, ~99.6 kB gzip — lazy-loading them
needs an async `t()`, not done), entry chunk (~83.5 kB), search
(~55.2 kB), CSS (~45.1 kB). The seed itself is ~13 kB gzip inside the
webDemo chunk. `dist/emoji/` (17.7 MB, 3,391 files) and `dist/pdfjs/`
(3.35 MB) are on-demand assets, not first-screen downloads; the demo
case has no PDFs or emoji pages, so a deploy may strip them, at the
cost of the editor's emoji picker images / PDF opening returning 404.

## Known limits and unverified items

- **Cloud AI generation unverified**: no endpoint/key in this
  environment. Demo without an endpoint is the labelled retrieval
  extract; with one, the request/response path is unit-tested with a
  fake fetch only.
- **Ollama generation unverified**: no Ollama here. The unreachable
  path is tested (honest error, sources still shown, disclosure lines
  written). From an https page, `http://localhost:11434` may also hit
  browser private-network/CORS rules — untested in a real browser.
- **Real-browser rendering unverified**: interaction is swept in
  happy-dom (no layout). Visual check, small-screen layout (the shell
  is a fixed two-column grid), and sidebar drag-resize (prototype had
  it, shell does not yet) still need a human pass.
- **Real-browser storage unverified**: IndexedDB persistence/reset is
  tested against fake-indexeddb. Safari private mode, storage quotas,
  and iframe-embedded storage partitioning are untested; the in-memory
  fallback with its on-screen notice is the degradation.
- **Multi-tab**: no cross-tab locking. Two tabs editing the same demo
  can overwrite each other; disclosure appends are serialised within a
  tab only.
- Reset clears IndexedDB only; the AI Demo/Local choice and demo clock
  in `localStorage` survive it.
- Disclosure export downloads `Disclosure Log.md`; the download itself
  is mock-tested, not verified in a real browser.
- Favicon and meta description are still Morrow's (shared `index.html`);
  the page title is set to the demo name at runtime.
- Desktop startup now lazy-loads its boot helpers; desktop launch after
  that change is verified by the Mac smoke line, not here.
