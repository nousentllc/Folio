# Technical Debt — visible ledger

Honest list of known limitations in the current build. Items are removed only when fixed
and covered by a test.

## Document engine
- **pdf-lib is unmaintained (2021).** Contained behind `src/main/engine/`; PDFium/qpdf are
  the planned successors (Ph. 4). We already patch one upstream quirk (page cache not
  invalidated on `removePage` — see `pageOps.ts`, covered by tests).
- **No appearance streams (/AP) on written markup/note annotations.** Acrobat, Preview, and pdf.js
  synthesize appearances (verified in smoke run), but some strict/print pipelines may not
  render them. Changed AcroForm widgets do receive selective appearances; generic annotation
  appearance generation remains future engine work.
- **Encrypted PDFs are view-only.** pdf.js decrypts for display (password prompt works);
  pdf-lib cannot edit them. A later Phase 4 qpdf/PDFium slice must add explicit permission handling
  and decrypt/re-encrypt editing; the current secure-raster export does not bypass this restriction.
- **Outline/bookmark destinations are not remapped after structural page edits** (delete/
  reorder can strand bookmark targets). Also, `reorder` rebuilds the document and drops the
  outline tree entirely. Needs page-tree-aware editing (Ph. 3 engine).
- **Annotations vs. page-structure edits:** applying index-shifting ops with unsaved
  annotations forces save-or-discard rather than remapping annotation page indices.

## Performance / memory
- Interactive sessions keep original bytes + pdf-lib doc + a serialized copy per edit in RAM. Fine into
  the hundreds of MB; thousands-of-pages workflows need disk-backed originals, incremental
  serialization, and page-render LRU eviction. Phase 2 jobs are disk-staged and bounded,
  but the interactive session representation has not yet been replaced.
- Each engine op re-serializes the whole document to refresh the viewer (seconds on huge
  files). Batching exists (organizer sends batches); incremental update does not.
- Page shells exist in the DOM for every page (content virtualized, shells not). ~5k pages
  is fine; 50k would need windowed shells.
- Unknown page sizes are estimated from page 1 until rendered → minor scroll jumps in
  mixed-size documents.

## Search / text
- Character-position → rectangle mapping interpolates proportionally within a pdf.js text
  item; highlight rects can be off by a couple of characters in variable-width fonts
  (match logic itself is exact).
- Literal search now normalizes whitespace, compatibility glyphs, typographic punctuation,
  line-ending hyphenation, and geometry-inferred item separators. Regex mode intentionally
  runs against the unnormalized extracted text so expressions retain literal control.
- Fuzzy search is deliberately word-based with bounded edit distance; it does not perform
  semantic/vector matching, and page scopes are explicit 1-based ranges rather than saved sets.
- Search highlights assume unrotated view; with view-rotation active, match rects on the
  page canvas can be misplaced (results list still correct).

## Forms
- Phase 3A–3B operates on existing AcroForms only. Form creation, partial or in-place flattening,
  annotation flattening, visual and cryptographic signatures, XFA, password/file/rich-text fields,
  push-button actions, and embedded JavaScript are not supported; the viewer labels these limits
  and never executes PDF actions.
- A fully supported, non-scripted AcroForm can be exported to a separate flattened copy. The engine
  refuses XFA, JavaScript/actions, unsupported fields, signature fields, and missing current
  appearances before it writes an output. The source, open session, drafts, and recovery journal
  remain intact; there is no partial or in-place flatten path.
- Changed text/dropdown/list appearances use Helvetica with WinAnsi encoding. Values that cannot
  be encoded are rejected before any field in the batch is mutated; untouched source appearances
  are preserved.
- Reorder/delete/duplicate/extract/merge/split and copying pages from a form-bearing PDF are blocked
  because pdf-lib can detach widgets or lose the AcroForm tree. Rotate and blank-page insertion keep
  existing page references and remain available.
- Form drafts are recovered and participate in save/close prompts, but they are separate from the
  structural page-operation history. Bulk clear/revert provides a one-step application Undo;
  focused controls use native browser undo. “Revert” means the last opened/saved PDF values, not
  the PDF `/DV` default-value semantics.

## Page overlays
- Headers, footers, page numbers, and watermarks are additive single-line page content. They do not
  locate, edit, reflow, or remove existing content, and visual coverage is never true redaction.
- Overlay text uses Helvetica/WinAnsi. The entire multi-page batch is encoded and geometry-checked
  before page mutation; Unicode text is refused until a suitable embedded font is bundled.
- Placement uses the visible CropBox/MediaBox intersection and accounts for mixed page sizes,
  intrinsic 0/90/180/270° rotation, display rotation, and direct or indirect `/UserUnit`. Malformed
  boxes, invalid units, unsupported rotations, and text that cannot fit are refused rather than
  silently clipped or misplaced.
- Folio refuses overlays on signature-bearing PDFs because any added page content would invalidate
  the signature. It does not yet provide a signature-validity or post-signing workflow.
- Preset placement does not perform semantic collision detection, tagged-PDF updates, or
  accessibility-order integration. Users must review the approximate preview and saved result.

## Security / redaction
- Phase 4A redaction is deliberately a **whole-document rasterized copy**, not native content-stream
  surgery. This removes hidden/searchable source content robustly but also removes vectors, text
  selection/search, links, forms, annotations, bookmarks, layers, accessibility structure, and
  signatures. The protected confirmation lists these losses before export.
- Every page is rendered to a lossless PNG at 144, 200, or 300 DPI and embedded in a fresh,
  rotation-zero PDF. Higher DPI materially increases CPU, peak memory, and output size; very large
  documents still need a disk-streaming pipeline rather than the current in-memory byte assembly.
- Marks are stored only as page/PDF-space rectangles and remain visibly red/hatched until export.
  The burn expands each edge outward by one output pixel. The independent verifier reparses the
  serialized output and requires black marked pixels, zero extractable text, no metadata/forms/
  annotations/active content/attachments, the expected page count, and a single revision.
- Export is new-copy and no-replace only. It refuses the source path, path aliases to the source,
  existing targets, malformed/out-of-page/duplicate marks, unsupported DPI, and any failed verifier
  condition. Source bytes, open session state, pending form values/annotations, and recovery data
  remain unchanged.
- Native/vector-preserving redaction, encrypted-input handling, configurable sanitization,
  metadata-only stripping, signed security-audit export, and PDF/A conversion remain unshipped.
  Native redaction will require a PDFium-class content engine and must retain the same independent
  verification discipline.

## App shell
- Renderer runs with `sandbox: false` (preload needs trimming to enable Chromium sandbox).
- Crash recovery fingerprints the primary source PDF but does not yet fingerprint secondary
  PDFs referenced by an unsaved `insertFromPdf` operation. If such a secondary file changes,
  replay may fail visibly rather than restore that insertion.
- Recents/settings are JSON, not SQLite (fine at current scale; see docs/STORAGE.md).
- Presentation mode relies on browser fullscreen; multi-display behavior untested.
- Custom app artwork/icons are packaged, but macOS and Windows installers remain unsigned.
- In-session text-input undo (Cmd+Z in form fields) uses the browser's native undo; the
  Edit-menu items only cover document edits.

## OCR / conversion
- English OCR is self-contained through bundled Tesseract.js WASM plus `eng` and `osd`
  models; native Tesseract remains preferred and is required for additional languages.
  LibreOffice is still an optional external dependency for Office conversion.
- English OCR jobs retain word confidence, line context, and PDF-space geometry for correction;
  the review editor lazily renders bounded source crops and regenerates a new searchable copy
  from the untouched source. Non-English correction awaits a bundled Unicode font.
- Quarter-turn orientation and bounded ±5° deskew are applied to OCR analysis while source
  graphics stay untouched. Folio inverse-maps each bundled-engine word box into PDF user space,
  including a rotated invisible text matrix; native Tesseract output retains its native layer.
- An unsigned Windows x64 NSIS candidate can be cross-built on macOS and contains the verified
  Windows canvas prebuild. It still needs install, launch, OCR, and smoke validation on real
  Windows x64 hardware or a Windows CI runner.
- PDF→Markdown/HTML is page-aware text extraction, not layout or table reconstruction.
- LibreOffice conversion is Office→PDF only. It can substitute fonts or vary pagination;
  Folio surfaces process warnings but cannot promise Microsoft Office rendering fidelity.
- Multi-page image export stages all pages before commit and removes newly committed outputs
  if a later commit fails. A directory-wide multi-file rename cannot be globally atomic.
