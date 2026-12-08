# Roadmap, Priorities, Risks

## Feature-priority matrix

| Capability | MVP (now) | Professional (Ph. 2–4) | Future (Ph. 5+) |
|---|---|---|---|
| Reader (views, zoom, selection, outline, thumbnails, presentation) | ✅ shipped | page-position minimap, reading aids | text-to-speech |
| Search | ✅ all/page-range native/OCR text (normalized literal/case/word/regex/fuzzy) | saved result sets | cross-library full-text |
| Annotations | ✅ markup + notes | shapes, ink, stamps, measurement, threads, import/export (XFDF), annotation flattening | summaries/exports |
| Page organization | ✅ full organizer + merge/split/extract | split by bookmarks/size, batch ops across files | auto document-boundary detection |
| OCR | ✅ Ph. 2 shipped: searchable copies, confidence reports, correction UI + source crops | non-English correction | pluggable commercial/AI engines |
| Conversion | ✅ Ph. 2 shipped: images/text/MD/HTML; Office via LibreOffice adapter | additional layout reconstruction | table reconstruction |
| Editing | ✅ Ph. 3B additive headers/footers/page numbers/watermarks | native text/image/link editing with honesty model | reflow-aware editing |
| Forms & signatures | ✅ existing AcroForm fill/revert/clear/save/reopen + supported flatten-to-copy | form creation, partial/in-place flattening, visual signatures | certificate-based digital signatures |
| Security | password-open (view) ✅ | ✅ Ph. 4A verified secure rasterized redaction; encryption, permissions, native/vector redaction, and sanitization underway | audit reports |
| Compare | — | ✅ Ph. 4 | accept/reject workflows |
| Library | recents + pins ✅ | — | ✅ Ph. 5: tags, collections, watched folders, dedupe, batch center |

## Phased plan

- **Phase 1 — Reader & page manager (delivered):** shell, tabs, rendering,
  search, thumbnails, outline, annotations (markup/notes), organizer, merge/split/extract,
  save/save-as with backups, recents + reading position, command palette, themes, tests, smoke harness.
- **Phase 2 — OCR & conversion (delivered, including Phase 2.1):** background job queue (journaled), Tesseract adapter,
  searchable-PDF writer, image/text/MD/HTML export, LibreOffice adapter, batch conversion,
  conversion reports, session crash journal, self-contained English OCR, page/range and
  force-OCR controls, orientation detection, bounded deskew preprocessing, inverse-mapped
  quarter-turn word geometry, English token review/correction, and lazy upright source crops.
- **Phase 3 — Editing & forms (underway):** Phase 3A delivered existing AcroForm detection,
  interactive fill, crash recovery, non-destructive save, and verified reopen. Phase 3B adds
  revert/clear with Undo, guarded supported-form flatten-to-copy, and persistent additive headers,
  footers, page numbers, and watermarks. Remaining work is the honest native content-editing model,
  reflow, form creation, partial/in-place and annotation flattening, and signatures.
- **Phase 4 — Security & pro workflows (underway):** Phase 4A ships copy-only secure rasterized
  redaction with an independent structural/text/pixel/revision verification pass. Remaining work is
  qpdf/PDFium-backed encryption + permissions, native/vector content removal, configurable sanitization,
  metadata stripping without rasterization, comparison, and PDF/A groundwork.
- **Phase 5 — Library:** SQLite index, tags/collections/watched folders/saved searches,
  duplicate detection, batch document management.

## Highest-risk technical challenges (ranked)

1. **True text editing with reflow (Ph. 3)** — the hardest problem in PDF tooling; mitigated
   by the honesty model: never pretend an uneditable region is editable.
2. **Native/vector redaction (Ph. 4)** — Phase 4A safely removes data through whole-document
   rasterization, but preserving vectors/search/accessibility while rewriting arbitrary nested content
   still requires a PDFium-class engine plus the same independent verification discipline.
3. **pdf-lib abandonment** — no encryption, limited content-stream/appearance support, cache quirks (one already patched);
   contained by the engine interface; PDFium is the successor candidate.
4. **Office conversion fidelity (Ph. 2)** — LibreOffice is good-not-perfect; ship conversion
   reports instead of overpromising.
5. **OCR quality & coordinate alignment (Ph. 2)** — quarter-turn/deskew mapping is shipped and
   regression-tested, but diverse real-world scan geometry remains quality-sensitive.
6. **Encrypted PDFs** — currently view-only (pdf.js decrypts; the structural engine cannot);
   qpdf/PDFium-backed decrypt, permission, and re-encrypt support remains a later Ph. 4 slice.
7. **Memory at scale** — sessions keep original + working copies in RAM; thousands-of-pages
   docs need disk-backed originals + eviction in a future engine/performance slice.
8. **Outline/named-destination preservation** — structural edits can strand bookmark
   destinations (documented in-app; fix scheduled with the Ph. 3 engine work).

## Feature-honesty strategy (how we avoid lying to users)

- **Capability flags per document:** e.g. encrypted/damaged files open **view-only** with a
  visible badge and reason; editing controls are disabled, not broken.
- **Warnings before lossy/structural actions:** overwrite confirmations state that a backup
  is kept; page-structure edits with unsaved annotations force an explicit save/discard choice.
- **Display-only vs. persistent operations are labeled** ("Rotate view (display only, not
  saved)" vs. organizer rotation which is a document edit).
- **Ph. 2+ conversions/OCR ship with reports**, not silent "success".
- **Form limits are visible:** unsupported/XFA/scripted fields are labeled, embedded actions are
  never executed, page-copy operations that could damage fields are blocked, and flatten-to-copy
  preflights the entire supported form before writing an output.
- **Page overlays are explicitly additive:** they are undoable document content, not native editing,
  reflow, content removal, or redaction; signed documents are refused rather than silently invalidated.
- **Secure redaction is explicitly rasterized and copy-only:** pending marks are red/hatched and labeled
  “not removed”; regular Save refuses while marks exist. The confirmation lists every fidelity and
  interactivity loss, and “verified” appears only after black-pixel, structural, text, and revision checks pass.
- **TECH_DEBT.md is part of the product**: every known limitation is written down where a
  developer or user can read it.

## Phase 1 acceptance criteria — status

| Criterion | Status |
|---|---|
| Open valid PDFs via dialog, drag-drop, recents; damaged/encrypted files fail soft (view-only or clear error, no crash) | ✅ (tests + smoke) |
| Render with continuous/single/two-page/presentation views, zoom/fit, view rotation, text selection | ✅ (smoke screenshots) |
| Search native/OCR text across all/page ranges with normalized literal/case/whole-word/regex/fuzzy modes; result list; highlight + navigate | ✅ (unit tests + scoped typo-search smoke) |
| Thumbnails, outline navigation, page position memory | ✅ |
| Markup + note annotations; author/colors; persisted as real PDF annotations on save; visible after reload | ✅ (engine test + smoke saved-file check) |
| Organizer: reorder/rotate/delete/duplicate/extract/insert; merge; split | ✅ (engine tests; organizer smoke) |
| Save As / confirmed overwrite; atomic writes; timestamped backup on overwrite; op undo/redo | ✅ (tests) |
| Automated suites green; scripted smoke run passes with screenshot + saved-file verification | ✅ 120 current tests, smoke PASS |

## First implementation milestone (was)
"App shell renders a real PDF with tabs, search, thumbnails, page ops, and verified
save — proven by automated tests plus a scripted smoke run with screenshots."
 **Delivered** (see `.smoke/` output and `npm test`).

## Phase 2 acceptance criteria — status

| Criterion | Status |
|---|---|
| Durable single-worker queue; progress, cancel, retry, interrupted-job recovery | ✅ repository + manager tests; real-app smoke |
| Tesseract capability/language discovery with honest unavailable state | ✅ |
| PDF rasterization without Poppler/Ghostscript and searchable-PDF composition that preserves source graphics | ✅ `pdfjs-dist` + `@napi-rs/canvas`; OCR integration + packaged smoke |
| Existing digital-text pages skipped by default; page-level confidence/warning report | ✅ |
| PDF → text/Markdown/HTML/PNG/JPEG and images → PDF | ✅ automated integration tests |
| Office → PDF through isolated LibreOffice profile; batch queueing | ✅ conditional real LibreOffice integration test + UI batch path |
| Outputs staged before commit; collisions fail visibly; explicit overwrites keep adjacent backups | ✅ |
| Unsaved page operations and annotations offered after restart only when source fingerprint matches | ✅ recovery tests |
| Conversion Center shows capabilities, durable history, reports, cancellation/retry, and output reveal | ✅ real-app screenshots |
| Packaged app loads native canvas and runs real OCR | ✅ packaged macOS smoke |
| OCR can target all/current/ranged pages and optionally process pages that already have text | ✅ shared range parser + executor selection + UI controls |
| English OCR remains usable without a native executable or network/model download | ✅ bundled WASM integration test with native adapter disabled |
| Quarter-turn orientation and ±5° deskew are measured, applied, and reported | ✅ rotated/skewed two-page integration fixture |
| Quarter-turn OCR words map back to rotated PDF text matrices instead of a stretched page overlay | ✅ pure transform assertions + searchable-PDF integration |
| Low-confidence English tokens can be reviewed, edited, and saved as a new searchable copy | ✅ durable review geometry + correction IPC + real-app smoke |
| Review selections show a bounded source-scan crop, including upright quarter-turn context | ✅ trusted lazy crop IPC + raster/geometry tests + real-app smoke |

**Remaining Phase 2 limits:** correction is English-only until a Unicode font is bundled, and extra
OCR models would materially increase installer size. An unsigned Windows x64 NSIS candidate is now cross-built with the Windows native
canvas prebuild verified inside it; installation, launch, OCR, and smoke acceptance still need a
real Windows runner. Those unvalidated behaviors are intentionally not represented as delivered.

**Phase 2 milestone:** “Queue a real scan in the packaged application, generate a
visual-preserving searchable PDF locally, and verify extracted OCR text after save.”
Delivered by `npm run package-smoke`.

## Phase 3A–3B forms and overlays acceptance criteria — status

| Criterion | Status |
|---|---|
| Detect existing AcroForm fields, values, flags, options, widgets, and page geometry without creating an empty form or deleting XFA | ✅ engine tests |
| Fill text/multiline, checkbox, radio, dropdown, and multi-select list widgets in the real viewer | ✅ interactive form layer + smoke screenshots |
| Honor required/read-only fields and visibly identify unsupported buttons, signatures, XFA, and scripted forms | ✅ fixture + engine/UI guards |
| Validate an entire value batch before mutation; preserve drafts after a failed save | ✅ form tests |
| Save a completed copy without changing the source; regenerate only changed field appearances; reopen from persisted PDF values | ✅ engine/session tests + Poppler visual check + smoke byte verification |
| Journal unsaved form values for crash recovery and clear drafts after a successful save | ✅ recovery/session tests |
| Revert unsaved form edits or clear every supported writable field, with one-step Undo and recovery-journal updates | ✅ real-app smoke state assertions + screenshots |
| Export a supported, non-scripted AcroForm as a static flattened copy while retaining the source, open session, pending drafts, and recovery state | ✅ engine/session tests + smoke source-byte verification |
| Remove the AcroForm tree and Widget annotations from a flattened output while preserving visible field appearances | ✅ structural assertions + independent extracted-text/visual checks |
| Offer flattening only as a new-copy export; refuse unsafe XFA, JavaScript/action, unsupported, signature, or missing-appearance inputs before writing output | ✅ adversarial form tests |
| Block form-destructive page copy/reorder/delete/duplicate/extract/merge/split paths while retaining safe rotate and blank-page insert | ✅ engine tests + UI errors |
| Add persistent headers, footers, page numbers, and watermarks to explicit page ranges with `{page}`, `{pages}`, and `{filename}` templates | ✅ pure engine + session tests; real-app dialog/saved-file smoke |
| Anchor page overlays to the visible CropBox/MediaBox intersection across mixed page sizes, intrinsic 0/90/180/270° rotation, display rotation, and direct/indirect `/UserUnit` | ✅ geometry/content-stream tests + rotated-page smoke |
| Validate the complete overlay batch and WinAnsi text before mutation; refuse signature-bearing PDFs | ✅ adversarial no-partial-mutation tests |
| Undo, redo, recover, and save page overlays without changing the source or losing an existing form tree | ✅ session/recovery tests |
| Full reader/OCR/forms/flatten/overlay smoke contract passes | ✅ retained within the current 25-screen real-app smoke; saved outputs independently re-parsed |

**Remaining Phase 3 limits:** Folio does not create forms; partially or in-place flatten forms;
flatten annotations; apply visual or cryptographic signatures; flatten XFA or JavaScript/action forms;
or edit password/file/rich-text fields. Form and overlay text appearances use Helvetica/WinAnsi, so
Unicode embedding remains a future slice. Page overlays add content but do not edit or reflow native
content and never remove underlying data for redaction. Native content editing, reflow, and
native/vector-preserving redaction remain open; the separately verified rasterized redaction path is
tracked below.

## Phase 4A secure rasterized redaction acceptance criteria — status

| Criterion | Status |
|---|---|
| Drag page regions in the real viewer and retain page/PDF-space geometry without storing selected confidential text | ✅ renderer pointer-capture flow + recovery assertions |
| Pending regions remain visibly red/hatched and labeled “marked - not removed”; regular Save/flatten/extract cannot omit them silently | ✅ renderer and main-process guards |
| Export only to a separately named copy while retaining the source bytes, open session, operations, annotations, form drafts, and marks | ✅ session/source/recovery tests + smoke |
| Apply pending form values and annotations to a cloned visible snapshot before rasterizing | ✅ queued session snapshot path |
| Rebuild every page from lossless pixels and burn marks black across CropBox, `/UserUnit`, and intrinsic 0/90/180/270° rotation | ✅ geometry/pixel tests + rotated-page smoke |
| Remove extractable text, metadata, AcroForm, annotations, actions, attachments, signatures, hidden objects, and prior revisions | ✅ hostile fixture + independent structure/text/revision checks |
| Reopen the serialized candidate and verify every marked pixel region is black before atomic no-replace commit | ✅ fail-closed production verifier + adversarial tests |
| Confirmation and result report disclose rasterization losses and all verification findings | ✅ protected real-app modal + screenshots 23–24 |
| Reopened output has zero text-search results and source remains byte-identical | ✅ real-app screenshot/output smoke contract |

**Remaining Phase 4 limits:** secure redaction rasterizes the complete document, so the copy loses
search/selection, vectors, links, forms, annotations, bookmarks, layers, accessibility, and signatures.
Folio does not yet offer native/vector-preserving redaction, encryption/permission authoring, configurable
non-raster sanitization, security audit-report export, document comparison, or PDF/A conversion. Encrypted
documents remain view-only. Real-Windows installation and this Phase 4 smoke workflow remain unvalidated.
