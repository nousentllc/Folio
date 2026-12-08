# Dependency & Licensing Matrix

## Shipped today (Phases 1–4A)

| Dependency | Version | License | Commercial distribution | Copyleft | Notes / risk |
|---|---|---|---|---|---|
| Electron | 33.x | MIT | ✅ | none | Chromium/Node bundled (their licenses permit distribution) |
| pdfjs-dist (pdf.js) | 4.10.x | Apache-2.0 | ✅ | none | Mozilla-maintained renderer; also synthesizes appearances for AP-less markup annotations (verified) |
| pdf-lib | 1.17.1 | MIT | ✅ | none | **Risk: unmaintained since 2021.** No encryption, no AP-stream generation. Isolated behind `src/main/engine/`; replacement candidates below. Known page-cache quirk on removePage is patched in our engine |
| @napi-rs/canvas | 1.0.x | MIT | ✅ | none | Node-API/Skia canvas used by main-process pdf.js OCR/conversion raster jobs and secure rasterized redaction; native package is rebuilt for Electron and unpacked from ASAR |
| tesseract.js / tesseract.js-core | 7.0.x | Apache-2.0 | ✅ | none | Bundled local WASM OCR fallback; no network calls or runtime model downloads |
| @tesseract.js-data/eng / osd | 1.0.0 | MIT | ✅ | none | Bundled English recognition plus orientation models; native Tesseract remains the multilingual adapter |
| React / React-DOM | 18.3 | MIT | ✅ | none | |
| zustand | 5.x | MIT | ✅ | none | |
| esbuild, TypeScript, vitest, electron-builder | dev-only | MIT/Apache-2.0 | ✅ (not shipped) | none | build/test tooling |

## Planned engines (Phases 2–5) — evaluated before adoption

| Candidate | License | Commercial OK | Copyleft obligations | Planned use / decision |
|---|---|---|---|---|
| Tesseract 5 native executable | Apache-2.0 | ✅ | none | **Implemented preferred external adapter:** local executable + traineddata, detected at runtime; invoked without a shell; bundled WASM is the automatic English fallback |
| LibreOffice (headless, separate process) | MPL-2.0 | ✅ | file-level; **invoke as external process, do not link** | **Implemented optional adapter:** Office→PDF only, fresh per-job profile, never bundled by default |
| qpdf | Apache-2.0 | ✅ | none | Phase 4 encryption/decryption, linearization, repair (CLI sidecar) |
| PDFium | BSD-3 | ✅ | none | Candidate pdf-lib successor for editing/redaction (native module or WASM) |
| SQLite (better-sqlite3) | Public domain / MIT | ✅ | none | Phase 5 library index |
| **MuPDF** | **AGPL-3.0** | ⚠️ only with commercial license from Artifex | strong copyleft | **Avoid** unless a commercial license is purchased; best-in-class editing otherwise |
| **Ghostscript** | **AGPL-3.0** | ⚠️ same | strong copyleft | **Avoid**; qpdf + PDFium cover our needs |
| Commercial OCR/SDKs (ABBYY, Apryse, etc.) | proprietary | paid | n/a | Only ever as optional adapters behind the same interfaces |

## Rules
1. Every new dependency gets a row here **before** it is merged.
2. AGPL code never ships in the default distribution.
3. Engines live behind interfaces so licensing problems are swappable problems.
4. External-process invocation (LibreOffice, qpdf) keeps copyleft at arm's length and
   isolates crashes from the app.
