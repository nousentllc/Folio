# Folio — Product Requirements (concise)

## Product
A local-first desktop PDF workspace replacing everyday Acrobat workflows: read, search,
annotate, organize pages, merge/split, convert, OCR, fill forms, sign, secure, and manage
documents — with no cloud dependency, no account, and no telemetry.

**Users:** professionals handling legal agreements, land/title records, energy documents,
engineering drawings, and academic/administrative paperwork.

## Principles (binding)
1. **Functional over theatrical** — no control ships unless its operation is implemented.
2. **Local-first** — documents never leave the device; any future cloud feature is opt-in.
3. **Desktop-first** — Windows is the priority target; macOS/Linux from the same codebase.
4. **Fast** — large documents must not freeze the UI; rendering is lazy, jobs cancelable.
5. **Non-destructive** — originals untouched until an explicit, confirmed save; overwrites
   are backed up; undo/redo for all document edits.
6. **Feature honesty** — capability limits are shown in the UI, not hidden
   (view-only badges, warnings before lossy operations, TECH_DEBT.md in the repo).

## Requirements by module (summary)
| Module | Requirements |
|---|---|
| Reader | Fast rendering; continuous/single/two-page/presentation views; zoom & fit modes; text selection/copy; all-page or page-range native/OCR text search with normalized literal, case/whole-word/regex and typo-tolerant modes; outline; thumbnails; remembered position; view rotation |
| Annotations | Highlight/underline/strikeout/squiggly, sticky notes; colors, author; annotation list; written as real PDF annotation objects on save; later: shapes, ink, stamps, annotation flattening |
| Page organization | Reorder (drag), rotate, delete, duplicate, extract, insert (blank/from PDF), merge, split (every N/ranges); batch selection |
| Page overlays (Ph. 3B, shipped) | Additive headers, footers, page numbers, and watermarks with templates and page ranges; persistent placement accounts for CropBox, quarter-turn rotation, and `/UserUnit`; signed documents are refused; overlays are not native editing, reflow, content removal, or redaction |
| Content editing (Ph. 3, remaining) | Honest editing model distinguishing native-editable / overlay / OCR-derived / uneditable content, with warnings; native content editing and reflow remain unshipped |
| OCR (Ph. 2, shipped) | Tesseract sidecar; visual-preserving searchable copies; page confidence/warnings; language discovery; existing-text skipping; token correction with source-scan crops |
| Conversion (Ph. 2, shipped) | PDF→images/text/Markdown/HTML; images→PDF; Office→PDF via isolated LibreOffice headless adapter; durable reports, no perfection claims |
| Forms & signatures (Ph. 3) | Existing AcroForm fill/save/reopen plus revert/clear with Undo and guarded supported-form flatten-to-copy shipped through Ph. 3B; form creation, partial/in-place flattening, annotation flattening, and visual signatures remain, with visual signatures kept distinct from cryptographic ones |
| Security (Ph. 4) | Shipped Phase 4A: users drag visibly unfinished redaction regions and export a separately named, whole-document rasterized copy; the output is committed only after independent black-pixel, zero-text, metadata/form/annotation/active-content, and single-revision checks pass. The UI discloses loss of vectors, search/selection, links, forms, annotations, bookmarks, layers, accessibility, and signatures. Remaining: encryption/permissions, native/vector-preserving content removal, configurable non-raster sanitization, and metadata-only stripping |
| Library (Ph. 5) | Tags, collections, watched folders, saved searches, full-text index, duplicate detection; files stay in place |
| Comparison (Ph. 4) | Visual + textual diff, page-level summaries, exportable reports |

## Non-goals (v1)
Cloud sync, collaboration/multi-user review, mobile, plugin ecosystem, AI features.

## Success criteria for the product
- Opening a 1,000-page document keeps the UI responsive.
- Every shipped button does what it says or is visibly disabled with a reason.
- A crash never corrupts a user's original file.
- A redaction is never presented as applied while it is only a visual mark, and a secure
  redacted copy is never committed when any required verification fails.
