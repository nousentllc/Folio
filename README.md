# Folio

## Research guide

Reviewed 23 December 2026 · [Source revision e31a26839](https://github.com/nousentllc/Folio/tree/e31a26839e2165792bcaa0ea8f2a7835979694b8)

### Manuscript and publication

[Folio](docs/ROADMAP.md) is a desktop PDF application. Its release milestones describe software capabilities.

### Findings and implications

The editor separates reversible annotations from rasterized redaction. That distinction matters when a saved document must no longer expose underlying text.

### Verification and Lean coverage

The [test scripts](package.json) cover application behavior and exported files. The checks use software tests without a Lean specification.

### Negative results and counterexamples

A visible overlay can leave the original content recoverable. Verify the saved result separately from its appearance in the editor.

### Open questions

Which documents still lose form behavior, searchable text or layout during conversion? The [technical debt list](TECH_DEBT.md) tracks known limitations.

### Versions and reproduction

Use the [lockfile](package-lock.json) with a clean installation. Run the documented unit and smoke tests on expendable copies, then inspect the exported files.

Local-first desktop PDF workspace — reader, page manager, annotator, OCR, converter, AcroForm filler, page-decoration tool, and verified rasterized redaction. No cloud, no
accounts, no telemetry. Phase 4 is underway in a staged plan toward a full Acrobat replacement
(see `docs/ROADMAP.md`).

![status](https://img.shields.io/badge/phase-4A%20shipped-blue)

## What works today (all real operations, no mockups)

- **Read:** fast pdf.js rendering; continuous / single / two-page / presentation views;
  zoom, fit-width/page, view rotation; text selection & copy; outline; lazy thumbnails;
  remembered reading position; dark/light themes; command palette (⌘K); multi-tab; drag-drop open.
- **Search:** live native/OCR text search across all pages or a page range; normalized whitespace,
  line-wrap dehyphenation, Unicode word boundaries, case-sensitive / whole-word / regex modes,
  optional word-based typo tolerance, snippets, highlights, and next/previous navigation.
- **Annotate:** highlight / underline / strikeout / sticky notes with colors and author;
  annotations panel; written into the PDF as real annotation objects on save.
- **Organize:** drag-reorder, rotate, delete, duplicate, extract, insert blank / from PDF;
  merge files; split by every-N or ranges; undo/redo (rebuilt from the original — always safe).
  Page-copy/rebuild operations remain blocked on interactive form PDFs whose field tree cannot be preserved.
- **Save:** Save As, or explicit confirmed overwrite with automatic timestamped backup;
  atomic writes; originals are never touched otherwise.
- **OCR:** self-contained English OCR with native Tesseract preferred when available; all/current/range
  selection, force-OCR, orientation and deskew preprocessing, exact inverse-mapped quarter-turn
  geometry, low-confidence token review/correction with lazy source-scan crops, cancellation,
  and verified text-layer output.
- **Convert:** PDF → text / Markdown / HTML / PNG / JPEG; images → PDF; Office → PDF
  through an isolated LibreOffice adapter; multi-file Office jobs queue as a batch.
- **Background jobs:** durable job journal, progress, cancel/retry, restart interruption
  recovery, isolated work folders, staged outputs, and persistent conversion reports.
- **Forms:** existing AcroForms render as native controls; text, multiline text, checkbox, radio,
  dropdown, and multi-select list values persist through Save As/reopen. Required/read-only states
  are honored, unsupported fields are visibly marked, and embedded PDF scripts never execute. Revert
  and clear actions offer one-step Undo. Supported, non-scripted AcroForms can be exported as a static
  flattened copy without changing the source or open session. Form creation, partial/in-place or
  annotation flattening, signatures, XFA/JavaScript flattening, and Unicode appearances remain unavailable.
- **Page decorations:** add persistent headers, footers, page numbers, and watermarks to selected page
  ranges with templates, placement, size, color, opacity, and display rotation. Placement is anchored to
  the visible CropBox and accounts for intrinsic quarter turns and `/UserUnit`; signed PDFs are refused.
  Decorations add content — they do not edit/reflow existing text or securely remove it for redaction.
- **Secure redaction:** drag visibly unfinished red hatched marks over page regions, review them by page,
  and export a separately named verified rasterized copy at 144/200/300 DPI. Folio rebuilds every page
  from lossless pixels, burns marked regions black, and refuses to publish until the reopened output has
  black marked pixels, zero extractable text, no metadata/forms/annotations/actions/attachments, and one
  fresh revision. The source remains untouched. This is deliberately lossy: the copy also loses vectors,
  search/selection, links, bookmarks, layers, accessibility, interactivity, and digital signatures.
- **Crash recovery:** unsaved structural edits, annotations, form values, and redaction rectangles are serialized into an
  atomic journal and offered for recovery only when the source fingerprint still matches; app/window
  close resolves every dirty tab before Electron exits.
- **Honesty:** encrypted PDFs open view-only with a password prompt and a visible badge;
  encryption/permission editing still awaits the qpdf Phase 4 slice. Damaged files fail soft.

Known limitations are tracked in [`TECH_DEBT.md`](TECH_DEBT.md).

## Setup

Requires Node.js ≥ 20. If none is installed, use the project-local toolchain pattern:

```sh
# one-time: install a self-contained Node LTS into .toolchain (macOS arm64 shown)
mkdir -p .toolchain && cd .toolchain \
  && curl -sSLO https://nodejs.org/dist/v24.18.0/node-v24.18.0-darwin-arm64.tar.xz \
  && tar -xJf node-v24.18.0-darwin-arm64.tar.xz && mv node-v24.18.0-darwin-arm64 node \
  && rm node-v24.18.0-darwin-arm64.tar.xz && cd ..
export PATH="$PWD/.toolchain/node/bin:$PATH"
```

```sh
npm install          # install dependencies
```

English OCR is self-contained. Folio prefers a native Tesseract 5 installation when one
is available, then falls back to its bundled local WASM engine and English/orientation
models. Set `FOLIO_TESSERACT_PATH` for a nonstandard native install or
`FOLIO_OCR_ENGINE=bundled` for diagnostics. Additional OCR languages require native
Tesseract traineddata. Office conversion is optional and detects LibreOffice or
`FOLIO_SOFFICE_PATH`; unavailable engines are shown with a reason.

## Commands

| Command | What it does |
|---|---|
| `npm start` | build + launch the app |
| `npm run build` | bundle main/preload/renderer (esbuild) + copy pdf.js assets |
| `npm run typecheck` | strict `tsc --noEmit` |
| `npm test` | vitest: engine, search, forms, overlays, secure redaction, page-range, OCR geometry/crop/correction, conversion, and recovery suites (120 tests) |
| `npm run fixtures` | generate the test-document corpus into `tests/fixtures/` |
| `npm run smoke` | build, launch the real app with an isolated profile, drive reader/OCR/forms/flatten/overlay/redaction workflows, capture 25 screenshots, and independently verify the saved outputs |
| `npm run package` | electron-builder unsigned distributable into `release/` |
| `npm run package:win` | build an unsigned Windows x64 NSIS installer into `release/` |
| `npm run package:win:dir` | build the unpacked Windows x64 app for packaging diagnostics |
| `npm run package-smoke` | package, launch the packaged binary, and run the full reader + OCR + forms + overlays + redaction smoke contract |

The Windows command can cross-build an unsigned NSIS x64 candidate on macOS and downloads
the pinned Windows canvas prebuild without replacing host-native build tools. Release acceptance
still requires installing and running the smoke contract on a real Windows x64 machine.

## Keyboard shortcuts (macOS shown; Ctrl on Windows/Linux)
⌘O open · ⌘S save (confirm overwrite) · ⌘⇧S save as · ⌘W close tab · ⌘F find ·
⌘G/⌘⇧G next/prev match · ⌘K command palette · ⌘B sidebar · ⌘+/−/0 zoom · ⌘1 fit width ·
⌘2 fit page · ⌘⇧O organizer · ⌘⇧C Conversion Center · ⌘⇧F presentation · ⌘Z/⌘⇧Z undo/redo document edits ·
Ctrl-Tab switch tabs · arrows page-turn in single/presentation modes.

## Documentation
- [`docs/PRD.md`](docs/PRD.md) — product requirements
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — stack decision, process model, repo layout
- [`docs/DEPENDENCIES.md`](docs/DEPENDENCIES.md) — dependency & licensing matrix
- [`docs/STORAGE.md`](docs/STORAGE.md) — local storage & future SQLite design
- [`docs/ROADMAP.md`](docs/ROADMAP.md) — phases, priorities, risks, acceptance criteria
- [`TECH_DEBT.md`](TECH_DEBT.md) — honest limitation ledger
