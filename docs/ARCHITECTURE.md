# Architecture

## Stack decision

**Chosen: Electron + strict TypeScript + React, pdf.js (display/background raster) + pdf-lib
(structure), with a fail-closed raster-redaction boundary and Tesseract/LibreOffice isolated as
optional sidecar processes.**

### Options evaluated

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| **Electron + TS** (chosen) | Most mature desktop-JS ecosystem; pdf.js is the best OSS PDF renderer and lives natively here; single language; Chromium text layer gives selection/search/accessibility; Win/macOS/Linux from one codebase | Larger memory/disk footprint than Tauri; Chromium bundle size | **Chosen** — fastest path to *working* software with the strongest PDF ecosystem; footprint is an acceptable cost for a document workstation app |
| Tauri + Rust | Small binaries, low memory, Rust safety | Rust PDF ecosystem immature for structural editing (lopdf is low-level); pdf.js would still do rendering, so we'd pay IPC-bridging costs for every byte; needs Rust toolchain; slower iteration | Revisit if footprint becomes a real complaint; engine abstraction keeps the door open |
| Native Windows (WinUI/C++/C#) | Best OS integration and performance ceiling | Kills macOS/Linux portability; smallest talent/library pool for PDF; slowest to build | Rejected |
| Hybrid (native doc services + web UI) | Best-of-both eventually | Two codebases and an IPC protocol before any feature ships | This is effectively our *end state*: heavy engines (OCR, conversion, redaction) will run as sidecar processes behind the engine interface |

### Engine abstraction (the load-bearing decision)
All document mutation goes through `src/main/engine/` — pure TypeScript, no Electron imports,
fully unit-tested. pdf-lib is today's implementation detail. Later phases add sidecar engines
(Tesseract, LibreOffice headless, qpdf/PDFium) behind the same interfaces, so any engine can
be replaced without touching UI code. The renderer never parses PDFs for editing; it only
displays bytes the main process hands it.

## Process model

```mermaid
flowchart LR
    subgraph Renderer["Renderer (sandboxed page)"]
        UI[React UI\ntabs · toolbar · panels]
        PDFJS[pdf.js\nrender + text layer + search text]
        Store[zustand store]
        UI --- Store
        UI --- PDFJS
    end
    subgraph Preload["Preload (contextBridge)"]
        API[typed folio API]
    end
    subgraph Main["Main process (Node)"]
        IPC[IPC handlers\nResult&lt;T&gt; errors]
        Sessions[Document sessions\noriginal bytes · op log · undo cursor]
        Engine[Engine (pure TS)\npage ops · annots · merge/split · atomic save]
        Stores[JSON stores\nsettings · recents · backups]
        Log[structured logger]
        Jobs[Durable job manager\nqueue · progress · cancel · reports]
        Raster[pdf.js + Skia canvas\nbackground page raster]
        Security[Secure raster redaction\nrebuild · independent verification · atomic commit]
    end
    subgraph Sidecars["Optional local sidecars"]
        Tess[Tesseract 5\nOCR · TSV · text-only PDF]
        LO[LibreOffice\nOffice to PDF]
    end
    FS[(File system)]
    UI -- invoke --> API -- IPC --> IPC
    IPC --> Sessions --> Engine --> FS
    IPC --> Stores --> FS
    IPC --> Jobs --> Raster
    IPC --> Sessions --> Security
    Security --> Raster
    Security --> FS
    Jobs --> Tess
    Jobs --> LO
    Jobs --> FS
    Main -- "command messages (menu, smoke)" --> UI
```

Key properties:
- **Main owns truth.** Sessions hold original bytes + an op log with an undo cursor. Undo
  rebuilds from the original — the original file is the always-correct baseline.
- **Renderer is display-only.** After each engine op, the renderer receives fresh bytes and
  re-renders via pdf.js. Unsaved annotations live in the renderer until save, when they are
  written as real PDF annotation objects.
- **Every IPC response is `Result<T>`** with typed error codes — no throwing across the bridge.
- **`app://` privileged scheme** serves the built renderer (CSP: `default-src 'self'`,
  no eval; pdf.js runs with `isEvalSupported: false`).
- **Atomic writes everywhere** (temp file + rename); overwrites keep timestamped backups
  in app data.
- **Jobs are durable and serialized.** Per-job atomic JSON records survive restart; only
  one CPU-heavy job runs at a time. Intermediate files and fresh LibreOffice profiles live
  in isolated OS-temp workspaces and are removed after termination.
- **Sidecars never receive shell strings.** Executables and argument arrays are passed
  directly to `spawn`; cancellation terminates the child process tree where supported.
- **Crash recovery remains journal-based.** Page operations and renderer annotations are
  persisted without copying full source documents. Replay requires a matching source fingerprint.
- **Redaction is a copy-only security boundary.** Pending rectangles are journaled as geometry,
  never confidential selected text. Export renders a cloned visible session into a new all-image
  PDF, burns marks with an outward safety edge, removes interactive/document structures, reparses
  the serialized bytes, verifies text/structure/revision state and marked pixels independently,
  then commits with no replacement. A failed check leaves no destination file.

## Repository structure

```
folio/
├── package.json            # scripts: build / start / test / smoke / typecheck / package
├── tsconfig.json           # strict
├── scripts/
│   ├── build.mjs           # esbuild: main, preload, renderer + static assets
│   ├── make-fixtures.mjs   # generates test corpus into tests/fixtures/
│   └── smoke.mjs           # builds, launches real app, captures screenshots, verifies saved file
├── src/
│   ├── shared/             # IPC-safe models + pure search core (used by renderer & tests)
│   ├── main/
│   │   ├── engine/         # PURE document engine: pageOps, annots, split, io, errors
│   │   ├── jobs/           # queue, raster/OCR/conversion adapters, process isolation
│   │   ├── security/       # secure raster-redaction rebuild + independent verifier
│   │   ├── recovery.ts     # atomic unsaved-session journal
│   │   ├── sessions.ts     # op log, undo cursor, save pipeline
│   │   ├── ipc.ts  menu.ts  stores.ts  logger.ts  smoke.ts  index.ts
│   ├── preload/index.ts    # contextBridge: the only main↔renderer surface
│   └── renderer/
│       ├── pdfService.ts   # pdf.js glue: documents, text cache, viewports
│       ├── store.ts        # zustand state
│       ├── actions.ts      # all IPC-touching logic
│       ├── commands.ts     # single command registry (menu/palette/keys/smoke)
│       └── components/     # viewer components + ConversionCenter
├── tests/                  # vitest: engine + search suites; fixture generators
├── docs/                   # PRD, ARCHITECTURE, DEPENDENCIES, STORAGE, ROADMAP
└── TECH_DEBT.md            # visible, honest limitation ledger
```

## Security posture
- `contextIsolation: true`, `nodeIntegration: false`; preload exposes a closed, typed API.
- PDFs are hostile input: parsing happens in the main process (pdf-lib) inside try/catch with
  typed failures, and in pdf.js's worker; a file that breaks the structural parser opens
  **view-only** instead of crashing.
- Strict CSP; no remote content, no telemetry, zero network calls at runtime.
- Secure redaction refuses source aliases and existing destinations, stages with owner-only
  permissions, rebuilds all pages without incremental revisions, and commits only after its
  independent structural/text/pixel checks pass. It does not claim native/vector redaction.
- TECH_DEBT: renderer `sandbox: true` pending preload trimming. Tesseract and LibreOffice
  run out-of-process; pdf-lib parsing and pdf.js background rasterization still run in main.
