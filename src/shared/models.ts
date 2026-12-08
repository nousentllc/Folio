// Shared domain models crossing the main/renderer boundary. Everything here
// must be structured-clone serializable.

export type PageOp =
  | { type: 'reorder'; order: number[] }
  | { type: 'rotate'; pages: number[]; delta: 90 | 180 | 270 }
  | { type: 'delete'; pages: number[] }
  | { type: 'duplicate'; pages: number[] }
  | { type: 'insertBlank'; index: number; width: number; height: number }
  | { type: 'insertFromPdf'; index: number; path: string; pages?: number[] }
  | { type: 'addTextOverlay'; spec: TextOverlaySpec }
  | { type: 'setMetadata'; meta: DocMetadataPatch };

export type TextOverlayPlacement =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right'
  | 'center';

/** Additive single-line text drawn relative to each page's displayed CropBox. */
export interface TextOverlaySpec {
  /** Explicit zero-based page indices. The list must be non-empty and contain no duplicates. */
  pages: number[];
  /** Supports {page} (one-based), {pages} (document total), and {filename}. */
  template: string;
  /** Deterministic value used when expanding {filename}; normally the source basename. */
  filename: string;
  placement: TextOverlayPlacement;
  fontSize: number;
  /** RGB components in the inclusive range 0..1. */
  color: [number, number, number];
  /** Inclusive range 0..1. */
  opacity: number;
  /** Counter-clockwise degrees in displayed page space. */
  displayRotation: number;
  /** Inset from the displayed CropBox edge in PDF points. Defaults to 24. */
  margin?: number;
}

export interface DocMetadataPatch {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
}

/** Rectangle in PDF user space (origin bottom-left, y grows upward). */
export interface PdfRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// ---- Phase 4 secure redaction ----

/** A user-selected region in PDF user space. The source document is never mutated. */
export interface RedactionMark {
  id: string;
  pageIndex: number;
  rect: PdfRect;
}

export type SecureRedactionDpi = 144 | 200 | 300;

/**
 * Copy-only secure-redaction export. Every output page is rebuilt from pixels,
 * so source text, metadata, attachments, forms, actions, and annotations cannot
 * remain behind a cosmetic rectangle.
 */
export interface SecureRedactionRequest {
  targetPath: string;
  redactions: RedactionMark[];
  dpi: SecureRedactionDpi;
  annotations: AnnotInput[];
  formValues?: FormValuePatch[];
}

export interface SecureRedactionVerification {
  zeroExtractableText: boolean;
  redactionPixelsBlack: boolean;
  noDocumentMetadata: boolean;
  noAnnotationsOrForms: boolean;
  noActiveContentOrAttachments: boolean;
  singleRevision: boolean;
}

export interface SecureRedactionReport {
  pageCount: number;
  redactionCount: number;
  dpi: SecureRedactionDpi;
  outputBytes: number;
  verification: SecureRedactionVerification;
  warnings: string[];
}

export interface SecureRedactionResult {
  path: string;
  report: SecureRedactionReport;
}

// ---- Phase 3 AcroForms ----

export type FormFieldKind =
  | 'text'
  | 'checkbox'
  | 'radio'
  | 'dropdown'
  | 'list'
  | 'button'
  | 'signature'
  | 'unsupported';

export type FormValue = string | string[] | boolean;

export interface FormWidgetInfo {
  id: string;
  pageIndex: number;
  rect: PdfRect;
  rotationDegrees: number;
  /** Radio widgets carry the option represented by that individual control. */
  option?: string;
}

export interface FormFieldInfo {
  name: string;
  kind: FormFieldKind;
  value: FormValue;
  options: string[];
  widgets: FormWidgetInfo[];
  readOnly: boolean;
  required: boolean;
  supported: boolean;
  unsupportedReason?: string;
  multiline?: boolean;
  multiSelect?: boolean;
  maxLength?: number;
}

export interface FormDocumentInfo {
  fields: FormFieldInfo[];
  /** XFA is deliberately reported without calling pdf-lib's destructive XFA conversion path. */
  hasXfa: boolean;
  /** Renderer-detected PDF JavaScript actions; Folio never executes them. */
  hasJavaScript: boolean;
}

export interface FormValuePatch {
  name: string;
  value: FormValue;
}

export type MarkupKind = 'highlight' | 'underline' | 'strikeout' | 'squiggly';

export type AnnotInput =
  | {
      kind: MarkupKind;
      pageIndex: number;
      rects: PdfRect[];
      color: [number, number, number];
      opacity: number;
      contents?: string;
      author: string;
    }
  | {
      kind: 'note';
      pageIndex: number;
      x: number;
      y: number;
      contents: string;
      color: [number, number, number];
      author: string;
    };

export type EngineErrorCode =
  | 'ENCRYPTED'
  | 'PARSE_FAILED'
  | 'INVALID_OP'
  | 'IO_ERROR'
  | 'NOT_FOUND'
  | 'DEPENDENCY_MISSING'
  | 'UNSUPPORTED_FORMAT'
  | 'OUTPUT_EXISTS'
  | 'PROCESS_FAILED'
  | 'CANCELED'
  | 'SOURCE_CHANGED'
  | 'INTERNAL';

export interface ErrorInfo {
  code: EngineErrorCode;
  message: string;
}

export interface SessionInfo {
  id: string;
  path: string | null;
  name: string;
  pageCount: number;
  /** false when the structural engine could not parse the file (encrypted/damaged). */
  editable: boolean;
  editableReason?: 'encrypted' | 'damaged';
}

export interface OpsResult {
  pageCount: number;
  canUndo: boolean;
  canRedo: boolean;
  bytes: Uint8Array;
}

export interface SaveRequest {
  targetPath: string;
  /** Explicit user confirmation is required before overwriting the source file. */
  overwrite: boolean;
  annotations: AnnotInput[];
  formValues?: FormValuePatch[];
}

/** Export-only request. Flattening always writes a separate copy and never advances the session baseline. */
export interface FlattenFormRequest {
  targetPath: string;
  annotations: AnnotInput[];
  formValues?: FormValuePatch[];
}

export interface SaveResult {
  path: string;
  pageCount: number;
  bytes: Uint8Array;
}

export type SplitSpec =
  | { mode: 'everyN'; n: number }
  | { mode: 'ranges'; ranges: string };

export interface RecentEntry {
  path: string;
  name: string;
  lastOpened: number;
  pinned: boolean;
  pageCount?: number;
  lastPage?: number;
}

export interface Settings {
  theme: 'system' | 'light' | 'dark';
  authorName: string;
  schemaVersion: number;
}

// ---- Phase 2 background jobs ----

export type JobState =
  | 'queued'
  | 'running'
  | 'interrupted'
  | 'succeeded'
  | 'failed'
  | 'canceled';

export type ImageOutputFormat = 'png' | 'jpeg';

interface JobSpecBase {
  /** Outputs are never replaced unless this was explicitly set by the caller. */
  overwrite?: boolean;
}

export type JobSpec =
  | (JobSpecBase & {
      kind: 'ocr';
      inputPath: string;
      outputPath: string;
      language: string;
      dpi: number;
      pages?: number[];
      skipTextPages: boolean;
      /** Detect quarter-turn scan orientation before recognition. Defaults to true for older jobs. */
      autoOrient?: boolean;
      /** Straighten small text-line skew during recognition. Defaults to true for older jobs. */
      deskew?: boolean;
    })
  | (JobSpecBase & {
      kind: 'pdf-to-text' | 'pdf-to-markdown' | 'pdf-to-html';
      inputPath: string;
      outputPath: string;
    })
  | (JobSpecBase & {
      kind: 'pdf-to-images';
      inputPath: string;
      outputDir: string;
      format: ImageOutputFormat;
      dpi: number;
      quality?: number;
    })
  | (JobSpecBase & {
      kind: 'images-to-pdf';
      inputPaths: string[];
      outputPath: string;
    })
  | (JobSpecBase & {
      kind: 'office-to-pdf';
      inputPath: string;
      outputPath: string;
    });

export interface JobProgress {
  phase: string;
  completed: number;
  total: number;
  message?: string;
}

export interface OcrReviewToken {
  id: string;
  text: string;
  confidence: number;
  /** Baseline origin in PDF user space. */
  x: number;
  y: number;
  /** OCR bounding-box dimensions in PDF points. */
  width: number;
  fontSize: number;
  rotationDegrees: number;
  context: string;
}

export interface OcrReviewPage {
  pageIndex: number;
  tokens: OcrReviewToken[];
}

export interface OcrCorrectionPatch {
  tokenId: string;
  text: string;
}

export interface OcrCorrectionResult {
  path: string;
  changedTokens: number;
}

export interface OcrTokenCrop {
  tokenId: string;
  pageIndex: number;
  png: Uint8Array;
  width: number;
  height: number;
}

export interface JobReport {
  jobId: string;
  kind: JobSpec['kind'];
  startedAt: number;
  finishedAt: number;
  inputs: string[];
  outputs: string[];
  engine?: { name: string; version?: string };
  pages?: {
    page: number;
    status: 'processed' | 'skipped' | 'failed';
    words?: number;
    meanConfidence?: number;
    lowConfidenceWords?: number;
    orientationDegrees?: number;
    orientationConfidence?: number;
    deskewDegrees?: number;
    reason?: string;
  }[];
  ocrReview?: { version: 1; pages: OcrReviewPage[] };
  correctionOutputs?: string[];
  warnings: string[];
}

export interface JobRecord {
  id: string;
  spec: JobSpec;
  state: JobState;
  progress: JobProgress;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  finishedAt?: number;
  outputs: string[];
  error?: ErrorInfo;
  report?: JobReport;
}

export interface EngineCapability {
  available: boolean;
  path?: string;
  version?: string;
  languages?: string[];
  reason?: string;
}

export interface RecoveryAnnotation {
  id: string;
  kind: MarkupKind | 'note';
  pageIndex: number;
  rects: PdfRect[];
  color: [number, number, number];
  opacity: number;
  contents?: string;
  author: string;
  createdAt: number;
}

export interface RecoveryEntry {
  sessionId: string;
  sourcePath: string;
  sourceSize: number;
  sourceMtimeMs: number;
  ops: PageOp[];
  cursor: number;
  annotations: RecoveryAnnotation[];
  /** Pending renderer-side form edits; optional for journals created before Phase 3. */
  formValues?: FormValuePatch[];
  /** Copy-only secure-redaction marks; optional for journals created before Phase 4. */
  redactions?: RedactionMark[];
  updatedAt: number;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: ErrorInfo };

export interface CommandMessage {
  id: string;
  arg?: string;
}
