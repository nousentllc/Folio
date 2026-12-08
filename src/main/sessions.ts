// Document sessions: the main process owns the authoritative editing state for
// every open document — original bytes, the op log with an undo cursor, and
// the current pdf-lib document. The renderer only ever receives serialized
// bytes to display. Originals on disk are never touched except by an explicit,
// confirmed save.
import path from 'node:path';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { PDFDocument } from 'pdf-lib';
import type {
  AnnotInput,
  FlattenFormRequest,
  FormDocumentInfo,
  FormValuePatch,
  OpsResult,
  PageOp,
  RedactionMark,
  RecoveryAnnotation,
  RecoveryEntry,
  SaveRequest,
  SaveResult,
  SecureRedactionDpi,
  SecureRedactionRequest,
  SecureRedactionResult,
  SessionInfo,
} from '../shared/models';
import {
  EngineError,
  addAnnotations,
  applyFormValues,
  applyOp,
  assertFlattenedForm,
  extractPages,
  flattenForm,
  hasAcroFormFields,
  loadPdf,
  readFileBytes,
  readFormFields,
  writeFileAtomic,
} from './engine';
import { log } from './logger';
import { RecoveryJournal } from './recovery';
import { writeSecureRedactedCopy } from './security/redaction';

interface Session {
  id: string;
  sourcePath: string | null;
  originalBytes: Uint8Array;
  doc: PDFDocument | null; // null when the structural engine cannot parse the file
  editableReason?: 'encrypted' | 'damaged';
  ops: PageOp[];
  cursor: number; // ops[0..cursor) are applied
  annotations: RecoveryAnnotation[];
  formValues: FormValuePatch[];
  redactions: RedactionMark[];
  sourceSize: number;
  sourceMtimeMs: number;
}

const sessions = new Map<string, Session>();
const sessionTails = new Map<string, Promise<unknown>>();

function enqueueSession<T>(id: string, task: () => Promise<T>): Promise<T> {
  const previous = sessionTails.get(id) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  sessionTails.set(id, next);
  const cleanup = () => {
    if (sessionTails.get(id) === next) sessionTails.delete(id);
  };
  void next.then(cleanup, cleanup);
  return next;
}

/** Directory for pre-overwrite backup copies; set at app startup. */
let backupDir: string | null = null;
let recoveryJournal: RecoveryJournal | null = null;
export function setBackupDir(dir: string): void {
  backupDir = dir;
}

export async function setRecoveryDir(dir: string): Promise<void> {
  recoveryJournal = new RecoveryJournal(dir);
  await recoveryJournal.init();
}

function get(id: string): Session {
  const s = sessions.get(id);
  if (!s) throw new EngineError('NOT_FOUND', `Unknown document session ${id}.`);
  return s;
}

function info(s: Session): SessionInfo {
  return {
    id: s.id,
    path: s.sourcePath,
    name: s.sourcePath ? path.basename(s.sourcePath) : 'Untitled.pdf',
    pageCount: s.doc?.getPageCount() ?? 0,
    editable: s.doc !== null,
    editableReason: s.editableReason,
  };
}

export async function openSession(filePath: string): Promise<{ session: SessionInfo; bytes: Uint8Array }> {
  const bytes = await readFileBytes(filePath);
  const stat = await fs.stat(filePath);
  const s: Session = {
    id: randomUUID(),
    sourcePath: filePath,
    originalBytes: bytes,
    doc: null,
    ops: [],
    cursor: 0,
    annotations: [],
    formValues: [],
    redactions: [],
    sourceSize: stat.size,
    sourceMtimeMs: stat.mtimeMs,
  };
  try {
    s.doc = await loadPdf(bytes);
  } catch (e) {
    if (e instanceof EngineError && e.code === 'ENCRYPTED') s.editableReason = 'encrypted';
    else s.editableReason = 'damaged';
    log('warn', 'session.open.uneditable', { path: filePath, reason: s.editableReason });
  }
  sessions.set(s.id, s);
  return { session: info(s), bytes };
}

export function closeSession(id: string): Promise<void> {
  return enqueueSession(id, async () => {
    sessions.delete(id);
    await recoveryJournal?.remove(id);
  });
}

async function persistRecovery(s: Session): Promise<void> {
  if (!recoveryJournal) return;
  if (s.cursor === 0 && s.annotations.length === 0 && s.formValues.length === 0 && s.redactions.length === 0) {
    await recoveryJournal.remove(s.id);
    return;
  }
  if (!s.sourcePath) return;
  await recoveryJournal.put({
    sessionId: s.id,
    sourcePath: s.sourcePath,
    sourceSize: s.sourceSize,
    sourceMtimeMs: s.sourceMtimeMs,
    ops: s.ops,
    cursor: s.cursor,
    annotations: s.annotations,
    formValues: s.formValues,
    redactions: s.redactions,
    updatedAt: Date.now(),
  });
}

function requireDoc(s: Session): PDFDocument {
  if (!s.doc) {
    throw new EngineError(
      s.editableReason === 'encrypted' ? 'ENCRYPTED' : 'PARSE_FAILED',
      s.editableReason === 'encrypted'
        ? 'This document is password-protected; it is view-only in this version.'
        : 'This document could not be parsed for editing; it is view-only.',
    );
  }
  return s.doc;
}

async function serialize(doc: PDFDocument): Promise<Uint8Array> {
  // Merely inspecting a form must never trigger pdf-lib's implicit appearance rewrite.
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

async function opsResult(s: Session): Promise<OpsResult> {
  const doc = requireDoc(s);
  return {
    pageCount: doc.getPageCount(),
    canUndo: s.cursor > 0,
    canRedo: s.cursor < s.ops.length,
    bytes: await serialize(doc),
  };
}

export function applyOps(id: string, ops: PageOp[]): Promise<OpsResult> {
  return enqueueSession(id, async () => {
    const s = get(id);
    const current = requireDoc(s);
    const unsafeForForms = new Set<PageOp['type']>(['reorder', 'delete', 'duplicate']);
    const indexShifting = new Set<PageOp['type']>(['reorder', 'delete', 'duplicate', 'insertBlank', 'insertFromPdf']);
    if (s.redactions.length > 0 && ops.some((op) => indexShifting.has(op.type))) {
      throw new EngineError(
        'INVALID_OP',
        'Clear or export the pending redaction marks before changing page order or page count.',
      );
    }
    if (hasAcroFormFields(current) && ops.some((op) => unsafeForForms.has(op.type))) {
      throw new EngineError(
        'INVALID_OP',
        'This page operation is disabled for form-bearing PDFs because the current engine cannot preserve the AcroForm field tree.',
      );
    }

    // Build the complete batch against a clone. Neither a later invalid op nor
    // a recovery-write failure may leak a partial mutation into the session.
    let doc = await loadPdf(await serialize(current));
    const nextOps = s.ops.slice(0, s.cursor);
    for (const op of ops) {
      doc = await applyOp(doc, op, readFileBytes);
      nextOps.push(op);
    }
    const candidate: Session = { ...s, doc, ops: nextOps, cursor: nextOps.length };
    const result = await opsResult(candidate);
    await persistRecovery(candidate);
    s.doc = candidate.doc;
    s.ops = candidate.ops;
    s.cursor = candidate.cursor;
    return result;
  });
}

async function rebuildTo(s: Session, cursor: number): Promise<PDFDocument> {
  let doc = await loadPdf(s.originalBytes);
  for (let i = 0; i < cursor; i++) {
    doc = await applyOp(doc, s.ops[i]!, readFileBytes);
  }
  return doc;
}

export function undo(id: string): Promise<OpsResult> {
  return enqueueSession(id, async () => {
    const s = get(id);
    requireDoc(s);
    if (s.cursor === 0) throw new EngineError('INVALID_OP', 'Nothing to undo.');
    const candidate: Session = { ...s, doc: await rebuildTo(s, s.cursor - 1), cursor: s.cursor - 1 };
    const result = await opsResult(candidate);
    await persistRecovery(candidate);
    s.doc = candidate.doc;
    s.cursor = candidate.cursor;
    return result;
  });
}

export function redo(id: string): Promise<OpsResult> {
  return enqueueSession(id, async () => {
    const s = get(id);
    requireDoc(s);
    if (s.cursor >= s.ops.length) throw new EngineError('INVALID_OP', 'Nothing to redo.');
    const candidate: Session = { ...s, doc: await rebuildTo(s, s.cursor + 1), cursor: s.cursor + 1 };
    const result = await opsResult(candidate);
    await persistRecovery(candidate);
    s.doc = candidate.doc;
    s.cursor = candidate.cursor;
    return result;
  });
}

export function journalAnnotations(id: string, annotations: RecoveryAnnotation[]): Promise<void> {
  return enqueueSession(id, async () => {
    const s = get(id);
    const next = annotations.map((annotation) => ({
      ...annotation,
      rects: annotation.rects.map((rect) => ({ ...rect })),
      color: [...annotation.color] as [number, number, number],
    }));
    await persistRecovery({ ...s, annotations: next });
    s.annotations = next;
  });
}

export function journalFormValues(id: string, values: FormValuePatch[]): Promise<void> {
  return enqueueSession(id, async () => {
    const s = get(id);
    const next = values.map((patch) => ({
      name: patch.name,
      value: Array.isArray(patch.value) ? [...patch.value] : patch.value,
    }));
    await persistRecovery({ ...s, formValues: next });
    s.formValues = next;
  });
}

export function journalRedactions(id: string, redactions: RedactionMark[]): Promise<void> {
  return enqueueSession(id, async () => {
    const s = get(id);
    const next = redactions.map((mark) => ({
      id: mark.id,
      pageIndex: mark.pageIndex,
      rect: { ...mark.rect },
    }));
    await persistRecovery({ ...s, redactions: next });
    s.redactions = next;
  });
}

export function getFormInfo(id: string): FormDocumentInfo {
  return readFormFields(requireDoc(get(id)));
}

async function backupOriginal(sourcePath: string): Promise<void> {
  if (!backupDir) {
    throw new EngineError('IO_ERROR', 'Cannot overwrite the source because the backup directory is unavailable.');
  }
  let dest: string;
  try {
    await fs.mkdir(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    dest = path.join(backupDir, `${stamp}-${randomUUID()}-${path.basename(sourcePath)}`);
    await fs.copyFile(sourcePath, dest);
  } catch (error) {
    log('warn', 'backup.failed', { sourcePath, error: String(error) });
    throw new EngineError(
      'IO_ERROR',
      `Cannot overwrite the source because its backup could not be created: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  try {
    // Keep the backup folder bounded.
    const entries = (await fs.readdir(backupDir)).sort();
    while (entries.length > 20) {
      const oldest = entries.shift()!;
      if (path.join(backupDir, oldest) === dest) continue;
      await fs.rm(path.join(backupDir, oldest), { force: true });
    }
  } catch (error) {
    // The required backup already exists; retention cleanup is best-effort.
    log('warn', 'backup.pruneFailed', { sourcePath, error: String(error) });
  }
}

async function saveSessionNow(id: string, req: SaveRequest): Promise<SaveResult> {
  const s = get(id);
  const doc = requireDoc(s);
  if (s.redactions.length > 0) {
    throw new EngineError(
      'INVALID_OP',
      'Regular Save cannot apply pending secure redaction marks. Export a verified secure redacted copy or clear the marks first.',
    );
  }
  const replacingSource = s.sourcePath
    ? await canonicalPath(req.targetPath) === await canonicalPath(s.sourcePath)
    : false;
  if (replacingSource && !req.overwrite) {
    throw new EngineError('INVALID_OP', 'Overwriting the original file requires explicit confirmation.');
  }

  // Apply annotations to a copy so a failed save never mutates session state.
  const formValues = req.formValues ?? [];
  let outDoc = doc;
  if (req.annotations.length > 0 || formValues.length > 0) {
    outDoc = await loadPdf(await serialize(doc));
    await applyFormValues(outDoc, formValues);
    addAnnotations(outDoc, req.annotations as AnnotInput[]);
  }
  const outBytes = await serialize(outDoc);

  if (req.overwrite && s.sourcePath && replacingSource) {
    await backupOriginal(s.sourcePath);
  }
  const savedDoc = await loadPdf(outBytes);
  await writeFileAtomic(req.targetPath, outBytes);
  const stat = await fs.stat(req.targetPath);

  // The saved file becomes the session's new baseline.
  s.sourcePath = req.targetPath;
  s.originalBytes = outBytes;
  s.doc = savedDoc;
  s.ops = [];
  s.cursor = 0;
  s.annotations = [];
  s.formValues = [];
  s.sourceSize = stat.size;
  s.sourceMtimeMs = stat.mtimeMs;
  await persistRecovery(s).catch((error) => {
    log('warn', 'session.recoveryCleanupFailed', { sessionId: s.id, error: String(error) });
  });
  log('info', 'session.saved', { path: req.targetPath, pages: s.doc.getPageCount() });
  return { path: req.targetPath, pageCount: s.doc.getPageCount(), bytes: outBytes };
}

export function saveSession(id: string, req: SaveRequest): Promise<SaveResult> {
  return enqueueSession(id, () => saveSessionNow(id, req));
}

async function canonicalPath(filePath: string): Promise<string> {
  const resolved = path.resolve(filePath);
  try {
    return await fs.realpath(resolved);
  } catch {
    try {
      const parent = await fs.realpath(path.dirname(resolved));
      return path.join(parent, path.basename(resolved));
    } catch {
      return resolved;
    }
  }
}

/** Write an irreversible flattened copy while leaving the open session and recovery journal unchanged. */
async function flattenFormCopyNow(id: string, req: FlattenFormRequest): Promise<SaveResult> {
  const s = get(id);
  const doc = requireDoc(s);
  if (s.redactions.length > 0) {
    throw new EngineError('INVALID_OP', 'Flattened form export cannot apply pending secure redaction marks.');
  }
  if (s.sourcePath && await canonicalPath(req.targetPath) === await canonicalPath(s.sourcePath)) {
    throw new EngineError('INVALID_OP', 'A flattened form must be saved as a separate copy; the source cannot be replaced.');
  }

  // All work happens on a clone. Any validation, appearance, or filesystem
  // failure therefore leaves the session, source, drafts, and journal intact.
  const outDoc = await loadPdf(await serialize(doc));
  await applyFormValues(outDoc, req.formValues ?? []);
  flattenForm(outDoc);
  addAnnotations(outDoc, req.annotations as AnnotInput[]);
  const outBytes = await serialize(outDoc);
  const verified = await loadPdf(outBytes);
  assertFlattenedForm(verified);
  await writeFileAtomic(req.targetPath, outBytes);
  log('info', 'session.formFlattenedCopy', { path: req.targetPath, pages: verified.getPageCount() });
  return { path: req.targetPath, pageCount: verified.getPageCount(), bytes: outBytes };
}

export function flattenFormCopy(id: string, req: FlattenFormRequest): Promise<SaveResult> {
  return enqueueSession(id, () => flattenFormCopyNow(id, req));
}

/**
 * Render the complete working snapshot into a new image-only PDF. The source,
 * open session, undo history, drafts, annotations, and redaction marks remain
 * unchanged; only the separately selected output path is written.
 */
async function secureRedactedCopyNow(
  id: string,
  req: SecureRedactionRequest,
): Promise<SecureRedactionResult> {
  const s = get(id);
  const doc = requireDoc(s);
  if (s.sourcePath && await canonicalPath(req.targetPath) === await canonicalPath(s.sourcePath)) {
    throw new EngineError('INVALID_OP', 'A secure redacted export must be saved as a separate copy; the source cannot be replaced.');
  }

  const snapshot = await loadPdf(await serialize(doc));
  await applyFormValues(snapshot, req.formValues ?? []);
  addAnnotations(snapshot, req.annotations as AnnotInput[]);
  const result = await writeSecureRedactedCopy(
    await serialize(snapshot),
    req.targetPath,
    req.redactions,
    req.dpi as SecureRedactionDpi,
  );
  log('info', 'session.secureRedactedCopy', {
    path: result.path,
    pages: result.report.pageCount,
    redactions: result.report.redactionCount,
    dpi: result.report.dpi,
  });
  return result;
}

export function secureRedactedCopy(id: string, req: SecureRedactionRequest): Promise<SecureRedactionResult> {
  return enqueueSession(id, () => secureRedactedCopyNow(id, req));
}

async function extractToFileNow(id: string, pages: number[], targetPath: string): Promise<{ path: string; pageCount: number }> {
  const s = get(id);
  const doc = requireDoc(s);
  if (s.redactions.length > 0) {
    throw new EngineError('INVALID_OP', 'Page extraction cannot apply pending secure redaction marks.');
  }
  if (hasAcroFormFields(doc)) {
    throw new EngineError(
      'INVALID_OP',
      'Page extraction is disabled for form-bearing PDFs until Folio can preserve their field tree.',
    );
  }
  const out = await extractPages(doc, pages);
  await writeFileAtomic(targetPath, await out.save({ useObjectStreams: false }));
  return { path: targetPath, pageCount: out.getPageCount() };
}

export function extractToFile(id: string, pages: number[], targetPath: string): Promise<{ path: string; pageCount: number }> {
  return enqueueSession(id, () => extractToFileNow(id, pages, targetPath));
}

export function sessionInfo(id: string): SessionInfo {
  return info(get(id));
}

export async function listRecoverable(): Promise<RecoveryEntry[]> {
  return recoveryJournal?.list() ?? [];
}

export async function discardRecovery(id: string): Promise<void> {
  await recoveryJournal?.remove(id);
}

export async function recoverSession(id: string): Promise<{
  session: SessionInfo;
  bytes: Uint8Array;
  annotations: RecoveryAnnotation[];
  formValues: FormValuePatch[];
  redactions: RedactionMark[];
}> {
  const entry = await recoveryJournal?.get(id);
  if (!entry) throw new EngineError('NOT_FOUND', 'This recovery entry no longer exists.');
  let stat;
  try {
    stat = await fs.stat(entry.sourcePath);
  } catch {
    throw new EngineError('SOURCE_CHANGED', 'The source file is no longer available at its original path.');
  }
  if (stat.size !== entry.sourceSize || Math.abs(stat.mtimeMs - entry.sourceMtimeMs) > 1) {
    throw new EngineError('SOURCE_CHANGED', 'The source file changed after the recovery journal was created.');
  }
  const originalBytes = await readFileBytes(entry.sourcePath);
  let doc = await loadPdf(originalBytes);
  for (let index = 0; index < entry.cursor; index++) {
    doc = await applyOp(doc, entry.ops[index]!, readFileBytes);
  }
  const session: Session = {
    id: entry.sessionId,
    sourcePath: entry.sourcePath,
    originalBytes,
    doc,
    ops: entry.ops,
    cursor: entry.cursor,
    annotations: entry.annotations,
    formValues: entry.formValues ?? [],
    redactions: entry.redactions ?? [],
    sourceSize: entry.sourceSize,
    sourceMtimeMs: entry.sourceMtimeMs,
  };
  sessions.set(session.id, session);
  return {
    session: info(session),
    bytes: await serialize(doc),
    annotations: entry.annotations,
    formValues: entry.formValues ?? [],
    redactions: entry.redactions ?? [],
  };
}
