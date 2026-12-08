// Action layer: everything that crosses IPC or coordinates store + pdfService.
import type {
  AnnotInput,
  FormDocumentInfo,
  FormFieldInfo,
  FormValue,
  FormValuePatch,
  JobSpec,
  PageOp,
  RedactionMark,
  RecentEntry,
  RecoveryEntry,
  SecureRedactionDpi,
} from '../shared/models';
import { findMatches, resolveSearchPages, searchQueryError, snippetAround } from '../shared/searchCore';
import * as pdf from './pdfService';
import { emptyForm, emptySearch, useStore, type LocalAnnot, type SearchResult, type TabState } from './store';

const api = () => window.folio;
const store = () => useStore.getState();

let scrollNonce = 1;
let jobSubscriptionReady = false;
let recoveryJournalingReady = false;
let appClosePreparing = false;
const formJournalTimers = new Map<string, number>();
let recoveryWarningAt = 0;

function warnRecoveryFailure(message: string): void {
  const now = Date.now();
  if (now - recoveryWarningAt < 5000) return;
  recoveryWarningAt = now;
  store().toast('error', `Crash recovery could not be updated: ${message}. Save your document soon.`);
}

export function requestScroll(tabId: string, page: number): void {
  store().patchTab(tabId, { scrollRequest: { page, nonce: scrollNonce++ }, currentPage: page });
}

function errToast(prefix: string, error: { message: string }): void {
  store().toast('error', `${prefix}: ${error.message}`);
}

function formPatches(tab: TabState): FormValuePatch[] {
  return Object.entries(tab.formDrafts).map(([name, value]) => ({ name, value }));
}

function clearedFormValue(field: FormFieldInfo): FormValue | undefined {
  if (!field.supported || field.readOnly) return undefined;
  switch (field.kind) {
    case 'text':
    case 'radio':
      return '';
    case 'checkbox':
      return false;
    case 'dropdown':
    case 'list':
      return [];
    default:
      return undefined;
  }
}

function sameDrafts(a: Record<string, FormValue>, b: Record<string, FormValue>): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => {
    const left = a[key];
    const right = b[key];
    if (Array.isArray(left) || Array.isArray(right)) {
      return Array.isArray(left) && Array.isArray(right)
        && left.length === right.length && left.every((value, index) => value === right[index]);
    }
    return left === right;
  });
}

function sameRedactions(a: RedactionMark[], b: RedactionMark[]): boolean {
  return a.length === b.length && a.every((mark, index) => {
    const other = b[index];
    return other != null && mark.id === other.id && mark.pageIndex === other.pageIndex &&
      mark.rect.x === other.rect.x && mark.rect.y === other.rect.y &&
      mark.rect.w === other.rect.w && mark.rect.h === other.rect.h;
  });
}

function noteEditorOpen(tabId: string): boolean {
  const modal = store().modal;
  return modal?.kind === 'note' && modal.tabId === tabId;
}

export function blockForNoteEditor(tabId: string): boolean {
  if (!noteEditorOpen(tabId)) return false;
  store().toast('info', 'Save or cancel the open sticky note before changing, saving, or closing this document.');
  return true;
}

function journalCurrentFormDrafts(tabId: string): void {
  const current = store().tabs.find((candidate) => candidate.id === tabId);
  if (!current) return;
  void api().journalFormValues(tabId, formPatches(current)).then((result) => {
    if (!result.ok) warnRecoveryFailure(result.error.message);
  });
}

function restoreFormDrafts(
  tabId: string,
  drafts: Record<string, FormValue>,
  expectedCurrent: Record<string, FormValue>,
): void {
  const current = store().tabs.find((candidate) => candidate.id === tabId);
  if (!current) return;
  if (current.saving || current.mutating) {
    store().toast('info', 'Wait for the current document operation to finish before undoing the form action.');
    return;
  }
  if (!sameDrafts(current.formDrafts, expectedCurrent)) {
    store().toast('info', 'Undo is unavailable because the form changed after that action.');
    return;
  }
  store().patchTab(tabId, { formDrafts: { ...drafts }, docVersion: current.docVersion + 1 });
  void api().journalFormValues(tabId, Object.entries(drafts).map(([name, value]) => ({ name, value }))).then((result) => {
    if (result.ok) return;
    const latest = store().tabs.find((candidate) => candidate.id === tabId);
    if (latest && sameDrafts(latest.formDrafts, drafts)) {
      store().patchTab(tabId, { formDrafts: { ...expectedCurrent }, docVersion: latest.docVersion + 1 });
    }
    warnRecoveryFailure(result.error.message);
  });
}

async function readForms(tabId: string): Promise<FormDocumentInfo> {
  const result = await api().getFormInfo(tabId);
  if (!result.ok) return emptyForm();
  const hasJavaScript = await pdf.hasJavaScript(tabId).catch(() => false);
  return { ...result.value, hasJavaScript };
}

export function toAnnotInput(a: LocalAnnot): AnnotInput {
  if (a.kind === 'note') {
    const r = a.rects[0] ?? { x: 72, y: 720, w: 0, h: 0 };
    return {
      kind: 'note',
      pageIndex: a.pageIndex,
      x: r.x,
      y: r.y,
      contents: a.contents ?? '',
      color: a.color,
      author: a.author,
    };
  }
  return {
    kind: a.kind,
    pageIndex: a.pageIndex,
    rects: a.rects,
    color: a.color,
    opacity: a.opacity,
    contents: a.contents,
    author: a.author,
  };
}

// ---- opening & closing documents ----

export async function openPath(path: string): Promise<void> {
  const s = store();
  const existing = s.tabs.find((t) => t.path === path);
  if (existing) {
    s.setActive(existing.id);
    return;
  }
  const res = await api().openSession(path);
  if (!res.ok) {
    errToast('Could not open file', res.error);
    return;
  }
  const { session, bytes } = res.value;

  let loadError: string | undefined;
  let pageCount = session.pageCount;
  let form = emptyForm();
  try {
    const doc = await pdf.loadDocument(session.id, bytes, (update, isRetry) => {
      useStore.setState({
        modal: {
          kind: 'password',
          retry: isRetry,
          resolve: (pwd) => update(pwd ?? ''),
        },
      });
    });
    pageCount = doc.numPages;
    if (session.editable) form = await readForms(session.id);
  } catch (e) {
    loadError =
      e instanceof Error && /password/i.test(e.message)
        ? 'A valid password is required to view this document.'
        : `This file could not be rendered: ${e instanceof Error ? e.message : String(e)}`;
    void api().closeSession(session.id);
  }

  const recent = s.recents.find((r) => r.path === path);
  const tab: TabState = {
    id: session.id,
    title: session.name,
    path: session.path,
    pageCount,
    editable: session.editable && !loadError,
    editableReason: session.editableReason,
    saving: false,
    mutating: false,
    loadError,
    currentPage: Math.min(recent?.lastPage ?? 0, Math.max(0, pageCount - 1)),
    scale: 1,
    zoomMode: 'fit-width',
    viewMode: 'continuous',
    viewRotation: 0,
    canUndo: false,
    canRedo: false,
    dirtyOps: false,
    annots: [],
    redoAnnots: [],
    redactions: [],
    redoRedactions: [],
    form,
    formDrafts: {},
    docVersion: 1,
    outline: null,
    search: emptySearch(),
    scrollRequest: (recent?.lastPage ?? 0) > 0 ? { page: recent!.lastPage!, nonce: scrollNonce++ } : null,
  };
  s.addTab(tab);
  void refreshRecents();

  if (!loadError) {
    void pdf.getOutline(session.id).then((outline) => store().patchTab(session.id, { outline }));
  }
}

export async function recoverEntry(entry: RecoveryEntry): Promise<void> {
  const s = store();
  const existing = s.tabs.find((tab) => tab.path === entry.sourcePath);
  if (existing) {
    s.setActive(existing.id);
    return;
  }
  const res = await api().openRecovery(entry.sessionId);
  if (!res.ok) {
    errToast('Recovery failed', res.error);
    return;
  }
  const { session, bytes, annotations, formValues, redactions } = res.value;
  try {
    const doc = await pdf.loadDocument(session.id, bytes);
    const form = session.editable ? await readForms(session.id) : emptyForm();
    s.addTab({
      id: session.id,
      title: session.name,
      path: session.path,
      pageCount: doc.numPages,
      editable: session.editable,
      editableReason: session.editableReason,
      saving: false,
      mutating: false,
      currentPage: 0,
      scale: 1,
      zoomMode: 'fit-width',
      viewMode: 'continuous',
      viewRotation: 0,
      canUndo: entry.cursor > 0,
      canRedo: entry.cursor < entry.ops.length,
      dirtyOps: entry.cursor > 0,
      annots: annotations,
      redoAnnots: [],
      redactions,
      redoRedactions: [],
      form,
      formDrafts: Object.fromEntries(formValues.map((patch) => [patch.name, patch.value])),
      docVersion: 1,
      outline: null,
      search: emptySearch(),
      scrollRequest: null,
    });
    useStore.setState({ modal: null });
    s.toast('success', `Recovered unsaved changes in ${session.name}`);
  } catch (error) {
    void api().closeSession(session.id);
    s.toast('error', `Recovered document could not be displayed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function openViaDialog(): Promise<void> {
  const res = await api().openPdfsDialog();
  if (res.ok) {
    for (const p of res.value) await openPath(p);
  }
}

async function clearPendingRedactions(tabId: string): Promise<boolean> {
  const current = store().tabs.find((tab) => tab.id === tabId);
  if (!current) return false;
  const expected = current.redactions;
  const result = await api().journalRedactions(tabId, []);
  if (!result.ok) {
    errToast('Could not clear redaction recovery state', result.error);
    return false;
  }
  const latest = store().tabs.find((tab) => tab.id === tabId);
  if (!latest || !sameRedactions(latest.redactions, expected)) {
    if (latest) void api().journalRedactions(tabId, latest.redactions);
    store().toast('error', 'Redaction marks changed while they were being cleared; the newer marks were kept.');
    return false;
  }
  store().patchTab(tabId, { redactions: [], redoRedactions: [] });
  return true;
}

export async function closeTab(tabId: string): Promise<void> {
  const s = store();
  const tab = s.tabs.find((t) => t.id === tabId);
  if (!tab) return;
  if (s.modal?.kind === 'secure-redaction') {
    s.toast('info', 'Finish or cancel the secure redaction dialog before closing this tab.');
    return;
  }
  if (blockForNoteEditor(tabId)) return;
  if (tab.saving || tab.mutating) {
    s.toast('info', 'Wait for the current document operation to finish before closing this tab.');
    return;
  }
  let exportedRedactedCopyForClose = false;
  if (tab.redactions.length > 0) {
    const choice = await s.confirm(
      `“${tab.title}” has ${tab.redactions.length} pending secure redaction mark${tab.redactions.length === 1 ? '' : 's'}.`,
      'Exporting rebuilds every page as pixels and permanently removes text layers, forms, links, metadata, attachments, scripts, comments, accessibility, and signatures from the new copy. The source stays unchanged; after a successful export this tab closes, and any editable session changes exist in the rasterized copy only.',
      [
        { id: 'export', label: 'Export redacted copy…', primary: true },
        { id: 'discard', label: 'Discard marks', danger: true },
        { id: 'cancel', label: 'Cancel' },
      ],
    );
    if (choice === 'cancel') return;
    if (choice === 'export') {
      const exported = await exportSecureRedactedCopy(tabId, 200, undefined, true);
      if (!exported) return;
      exportedRedactedCopyForClose = true;
    } else if (!await clearPendingRedactions(tabId)) {
      return;
    }
  }
  const afterRedactions = store().tabs.find((candidate) => candidate.id === tabId) ?? tab;
  if (!exportedRedactedCopyForClose && (afterRedactions.dirtyOps || afterRedactions.annots.length > 0 || Object.keys(afterRedactions.formDrafts).length > 0)) {
    const choice = await s.confirm(
      `“${afterRedactions.title}” has unsaved changes.`,
      'Folio never modifies the original file until you save.',
      [
        { id: 'save', label: 'Save As…', primary: true },
        { id: 'discard', label: 'Discard changes', danger: true },
        { id: 'cancel', label: 'Cancel' },
      ],
    );
    if (choice === 'cancel') return;
    if (choice === 'save') {
      const saved = await saveAs(tabId);
      if (!saved) return;
    }
  }
  const latest = store().tabs.find((candidate) => candidate.id === tabId) ?? afterRedactions;
  if (latest.path) void api().savePosition(latest.path, latest.currentPage);
  const closed = await api().closeSession(tabId);
  if (!closed.ok) {
    errToast('Could not close document safely', closed.error);
    return;
  }
  await pdf.destroyDocument(tabId).catch(() => undefined);
  s.removeTab(tabId);
}

/** Resolve an Electron window-close request only after every tab is safely closed. */
export async function prepareAppClose(): Promise<void> {
  if (appClosePreparing) return;
  appClosePreparing = true;
  window.folio.log('info', 'renderer.prepareAppClose', { tabs: store().tabs.length });
  try {
    const state = store();
    const noteModal = state.modal;
    if (noteModal?.kind === 'note') {
      blockForNoteEditor(noteModal.tabId);
      api().resolveAppClose(false);
      return;
    }
    if (noteModal?.kind === 'secure-redaction') {
      state.toast('info', 'Finish or cancel the secure redaction dialog before closing Folio.');
      api().resolveAppClose(false);
      return;
    }
    if (state.tabs.some((tab) => tab.saving || tab.mutating)) {
      state.toast('info', 'Wait for the current document operation to finish before closing Folio.');
      api().resolveAppClose(false);
      return;
    }
    for (const tabId of state.tabs.map((tab) => tab.id)) {
      await closeTab(tabId);
      if (store().tabs.some((tab) => tab.id === tabId)) {
        api().resolveAppClose(false);
        return;
      }
    }
    api().resolveAppClose(true);
  } catch (error) {
    store().toast('error', `Folio could not close safely: ${error instanceof Error ? error.message : String(error)}`);
    api().resolveAppClose(false);
  } finally {
    appClosePreparing = false;
  }
}

export async function refreshRecents(): Promise<void> {
  const res = await api().getRecents();
  if (res.ok) useStore.setState({ recents: res.value });
}

// ---- structural page operations ----

const SHIFTING_OPS = new Set(['reorder', 'delete', 'duplicate', 'insertBlank', 'insertFromPdf']);

export async function applyOps(tabId: string, ops: PageOp[]): Promise<boolean> {
  const s = store();
  const tab = s.tabs.find((t) => t.id === tabId);
  if (!tab) return false;
  if (blockForNoteEditor(tabId)) return false;
  if (tab.saving || tab.mutating) {
    s.toast('info', 'Another document operation is already in progress.');
    return false;
  }
  if (!tab.editable) {
    s.toast('error', 'This document is view-only and cannot be edited.');
    return false;
  }
  const formUnsafe = new Set<PageOp['type']>(['reorder', 'delete', 'duplicate']);
  if ((tab.form.fields.length > 0 || tab.form.hasXfa) && ops.some((op) => formUnsafe.has(op.type))) {
    s.toast('error', 'This page operation is unavailable because the current engine cannot preserve the PDF form field tree.');
    return false;
  }
  const shifts = ops.some((o) => SHIFTING_OPS.has(o.type));
  if (shifts && tab.redactions.length > 0) {
    const choice = await s.confirm(
      'Export or clear redaction marks before reorganizing pages?',
      'Changing page order or page count would detach pending redaction rectangles from the content they were placed over.',
      [
        { id: 'export', label: 'Export redacted copy…', primary: true },
        { id: 'clear', label: 'Clear marks', danger: true },
        { id: 'cancel', label: 'Cancel' },
      ],
    );
    if (choice === 'cancel') return false;
    if (choice === 'export') {
      if (!await exportSecureRedactedCopy(tabId, 200, undefined, true)) return false;
      if (!await clearPendingRedactions(tabId)) return false;
    } else if (!await clearPendingRedactions(tabId)) {
      return false;
    }
  }
  if (shifts && tab.annots.length > 0) {
    const choice = await s.confirm(
      'Save annotations before reorganizing pages?',
      'Page structure changes would misplace unsaved annotations, so Folio asks you to save or discard them first.',
      [
        { id: 'save', label: 'Save As…', primary: true },
        { id: 'discard', label: 'Discard annotations', danger: true },
        { id: 'cancel', label: 'Cancel' },
      ],
    );
    if (choice === 'cancel') return false;
    if (choice === 'save') {
      const saved = await saveAs(tabId);
      if (!saved) return false;
    } else {
      s.patchTab(tabId, { annots: [], redoAnnots: [] });
    }
  }
  s.patchTab(tabId, { mutating: true });
  try {
    const res = await api().applyOps(tabId, ops);
    if (!res.ok) {
      errToast('Edit failed', res.error);
      return false;
    }
    await pdf.reloadDocument(tabId, res.value.bytes);
    const form = await readForms(tabId);
    const t = store().tabs.find((x) => x.id === tabId);
    store().patchTab(tabId, {
      pageCount: res.value.pageCount,
      canUndo: res.value.canUndo,
      canRedo: res.value.canRedo,
      dirtyOps: res.value.canUndo,
      docVersion: (t?.docVersion ?? 1) + 1,
      currentPage: Math.min(t?.currentPage ?? 0, res.value.pageCount - 1),
      search: emptySearch(),
      form,
    });
    return true;
  } catch (error) {
    s.toast('error', `Edit failed: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  } finally {
    if (store().tabs.some((candidate) => candidate.id === tabId)) s.patchTab(tabId, { mutating: false });
  }
}

async function undoRedo(tabId: string, which: 'undo' | 'redo'): Promise<void> {
  const current = store().tabs.find((tab) => tab.id === tabId);
  if (!current || blockForNoteEditor(tabId)) return;
  if (current.saving || current.mutating) {
    store().toast('info', 'Wait for the current document operation to finish before editing.');
    return;
  }
  store().patchTab(tabId, { mutating: true });
  try {
    const res = which === 'undo' ? await api().undo(tabId) : await api().redo(tabId);
    if (!res.ok) {
      errToast(which === 'undo' ? 'Undo failed' : 'Redo failed', res.error);
      return;
    }
    await pdf.reloadDocument(tabId, res.value.bytes);
    const form = await readForms(tabId);
    const t = store().tabs.find((x) => x.id === tabId);
    store().patchTab(tabId, {
      pageCount: res.value.pageCount,
      canUndo: res.value.canUndo,
      canRedo: res.value.canRedo,
      dirtyOps: res.value.canUndo,
      docVersion: (t?.docVersion ?? 1) + 1,
      currentPage: Math.min(t?.currentPage ?? 0, res.value.pageCount - 1),
      search: emptySearch(),
      form,
    });
  } finally {
    if (store().tabs.some((candidate) => candidate.id === tabId)) store().patchTab(tabId, { mutating: false });
  }
}

/** Cmd/Ctrl+Z: copy-only redaction marks, annotations, then structural ops. */
export function undo(tabId: string): void {
  const tab = store().tabs.find((t) => t.id === tabId);
  if (!tab || tab.saving || tab.mutating || blockForNoteEditor(tabId)) return;
  if (tab.redactions.length > 0) {
    store().undoRedaction(tabId);
  } else if (tab.annots.length > 0) {
    store().undoAnnot(tabId);
  } else if (tab.canUndo) {
    void undoRedo(tabId, 'undo');
  }
}

export function redo(tabId: string): void {
  const tab = store().tabs.find((t) => t.id === tabId);
  if (!tab || tab.saving || tab.mutating || blockForNoteEditor(tabId)) return;
  if (tab.redoRedactions.length > 0) {
    store().redoRedaction(tabId);
  } else if (tab.redoAnnots.length > 0) {
    store().redoAnnot(tabId);
  } else if (tab.canRedo) {
    void undoRedo(tabId, 'redo');
  }
}

// ---- saving ----

async function doSave(tabId: string, targetPath: string, overwrite: boolean): Promise<boolean> {
  const s = store();
  const tab = s.tabs.find((t) => t.id === tabId);
  if (!tab) return false;
  if (blockForNoteEditor(tabId)) return false;
  if (tab.saving || tab.mutating) {
    s.toast('info', 'Another document operation is already in progress.');
    return false;
  }
  if (tab.redactions.length > 0) {
    s.toast('error', 'Regular Save does not apply secure redaction marks. Export a verified secure redacted copy or clear the marks first.');
    return false;
  }
  s.patchTab(tabId, { saving: true });
  window.clearTimeout(formJournalTimers.get(tabId));
  formJournalTimers.delete(tabId);
  try {
    const res = await api().saveSession(tabId, {
      targetPath,
      overwrite,
      annotations: tab.annots.map(toAnnotInput),
      formValues: formPatches(tab),
    });
    if (!res.ok) {
      journalCurrentFormDrafts(tabId);
      errToast('Save failed', res.error);
      return false;
    }
    await pdf.reloadDocument(tabId, res.value.bytes);
    const form = await readForms(tabId);
    const t = store().tabs.find((x) => x.id === tabId);
    s.patchTab(tabId, {
      path: res.value.path,
      title: res.value.path.split('/').pop() ?? tab.title,
      pageCount: res.value.pageCount,
      annots: [],
      redoAnnots: [],
      form,
      formDrafts: {},
      dirtyOps: false,
      canUndo: false,
      canRedo: false,
      saving: false,
      docVersion: (t?.docVersion ?? 1) + 1,
    });
    const savedPath = res.value.path;
    s.toast('success', `Saved ${savedPath.split('/').pop()}`, {
      label: 'Show in folder',
      run: () => void api().showInFolder(savedPath),
    });
    void refreshRecents();
    return true;
  } catch (error) {
    journalCurrentFormDrafts(tabId);
    s.toast('error', `Save failed: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  } finally {
    const current = store().tabs.find((candidate) => candidate.id === tabId);
    if (current?.saving) s.patchTab(tabId, { saving: false });
  }
}

/** Direct save to a known path (used by the smoke harness; no dialogs). */
export async function saveToPath(tabId: string, targetPath: string, overwrite: boolean): Promise<boolean> {
  return doSave(tabId, targetPath, overwrite);
}

export async function saveAs(tabId: string): Promise<boolean> {
  const s = store();
  const tab = s.tabs.find((t) => t.id === tabId);
  if (!tab) return false;
  if (blockForNoteEditor(tabId)) return false;
  if (tab.saving || tab.mutating) {
    s.toast('info', 'Another document operation is already in progress.');
    return false;
  }
  if (!tab.editable) {
    s.toast('error', 'This document is view-only; saving a copy of edits is not available.');
    return false;
  }
  if (tab.redactions.length > 0) {
    s.toast('error', 'Regular Save As does not redact content. Use Security: Secure Rasterized Redacted Copy, or clear the marks first.');
    return false;
  }
  const suggested = tab.path ? tab.path.replace(/\.pdf$/i, ' (edited).pdf') : tab.title;
  const dlg = await api().savePdfDialog(suggested);
  if (!dlg.ok || !dlg.value) return false;
  if (tab.path && dlg.value === tab.path) return saveOverwrite(tabId);
  return doSave(tabId, dlg.value, false);
}

export async function saveOverwrite(tabId: string): Promise<boolean> {
  const s = store();
  const tab = s.tabs.find((t) => t.id === tabId);
  if (!tab) return false;
  if (blockForNoteEditor(tabId)) return false;
  if (tab.saving || tab.mutating) {
    s.toast('info', 'Another document operation is already in progress.');
    return false;
  }
  if (tab.redactions.length > 0) {
    s.toast('error', 'Regular Save does not redact content. Use Security: Secure Rasterized Redacted Copy, or clear the marks first.');
    return false;
  }
  if (!tab.path) return saveAs(tabId);
  if (!tab.dirtyOps && tab.annots.length === 0 && Object.keys(tab.formDrafts).length === 0) {
    s.toast('info', 'No changes to save.');
    return false;
  }
  const choice = await s.confirm(
    `Overwrite “${tab.title}”?`,
    'The original file will be replaced. A timestamped backup copy is kept in Folio’s app data folder.',
    [
      { id: 'overwrite', label: 'Overwrite', danger: true },
      { id: 'saveas', label: 'Save As…', primary: true },
      { id: 'cancel', label: 'Cancel' },
    ],
  );
  if (choice === 'cancel') return false;
  if (choice === 'saveas') return saveAs(tabId);
  return doSave(tabId, tab.path, true);
}

// ---- form completion tools ----

/** Restore controls to values in the last opened/saved PDF, not AcroForm /DV defaults. */
export async function revertFormEdits(tabId: string): Promise<void> {
  const s = store();
  const tab = s.tabs.find((candidate) => candidate.id === tabId);
  if (blockForNoteEditor(tabId)) return;
  if (tab?.saving || tab?.mutating) {
    s.toast('info', 'Wait for the current document operation to finish before editing form fields.');
    return;
  }
  if (!tab || Object.keys(tab.formDrafts).length === 0) {
    s.toast('info', 'There are no unsaved form edits to revert.');
    return;
  }
  const choice = await s.confirm(
    'Revert unsaved form edits?',
    'Every form control will return to the value stored in the last opened or saved PDF.',
    [
      { id: 'revert', label: 'Revert edits', danger: true },
      { id: 'cancel', label: 'Cancel' },
    ],
  );
  if (choice !== 'revert') return;
  const previousDrafts = { ...tab.formDrafts };
  const appliedDrafts: Record<string, FormValue> = {};
  s.patchTab(tabId, { formDrafts: appliedDrafts, docVersion: tab.docVersion + 1 });
  const result = await api().journalFormValues(tabId, []);
  if (!result.ok) {
    const current = store().tabs.find((candidate) => candidate.id === tabId);
    if (current && sameDrafts(current.formDrafts, appliedDrafts)) {
      s.patchTab(tabId, { formDrafts: previousDrafts, docVersion: current.docVersion + 1 });
      errToast('Could not update recovery journal; form edits were restored', result.error);
    } else {
      journalCurrentFormDrafts(tabId);
      errToast('Could not update recovery journal; newer form edits were kept', result.error);
    }
  } else {
    s.toast('success', 'Reverted unsaved form edits.', {
      label: 'Undo',
      run: () => restoreFormDrafts(tabId, previousDrafts, appliedDrafts),
    });
  }
}

/** Clear every supported editable field while retaining unsupported/read-only values. */
export async function clearFormFields(tabId: string): Promise<void> {
  const s = store();
  const tab = s.tabs.find((candidate) => candidate.id === tabId);
  if (!tab) return;
  if (blockForNoteEditor(tabId)) return;
  if (tab.saving || tab.mutating) {
    s.toast('info', 'Wait for the current document operation to finish before editing form fields.');
    return;
  }
  const clearable = tab.form.fields
    .map((field) => ({ field, value: clearedFormValue(field) }))
    .filter((item): item is { field: FormFieldInfo; value: FormValue } => item.value !== undefined);
  if (clearable.length === 0) {
    s.toast('info', 'This PDF has no supported editable form fields to clear.');
    return;
  }
  const required = clearable.filter(({ field }) => field.required).length;
  const choice = await s.confirm(
    `Clear ${clearable.length} form field${clearable.length === 1 ? '' : 's'}?`,
    `Read-only and unsupported fields stay unchanged.${required > 0 ? ` ${required} required field${required === 1 ? '' : 's'} will be blank; required is a submission flag and does not prevent saving.` : ''}`,
    [
      { id: 'clear', label: 'Clear fields', danger: true },
      { id: 'cancel', label: 'Cancel' },
    ],
  );
  if (choice !== 'clear') return;
  const previousDrafts = { ...tab.formDrafts };
  for (const { field, value } of clearable) s.setFormValue(tabId, field.name, value);
  const updated = store().tabs.find((candidate) => candidate.id === tabId);
  if (!updated) return;
  const appliedDrafts = { ...updated.formDrafts };
  s.patchTab(tabId, { docVersion: updated.docVersion + 1 });
  const result = await api().journalFormValues(tabId, formPatches({ ...updated, formDrafts: appliedDrafts }));
  if (!result.ok) {
    const current = store().tabs.find((candidate) => candidate.id === tabId);
    if (current && sameDrafts(current.formDrafts, appliedDrafts)) {
      s.patchTab(tabId, { formDrafts: previousDrafts, docVersion: current.docVersion + 1 });
      errToast('Could not update recovery journal; previous form values were restored', result.error);
    } else {
      journalCurrentFormDrafts(tabId);
      errToast('Could not update recovery journal; newer form edits were kept', result.error);
    }
  } else {
    s.toast('success', `Cleared ${clearable.length} form field${clearable.length === 1 ? '' : 's'}.`, {
      label: 'Undo',
      run: () => restoreFormDrafts(tabId, previousDrafts, appliedDrafts),
    });
  }
}

/** Export the current form appearance as non-interactive page content in a new file. */
export async function exportFlattenedFormCopy(tabId: string): Promise<boolean> {
  const s = store();
  const tab = s.tabs.find((candidate) => candidate.id === tabId);
  if (!tab) return false;
  if (blockForNoteEditor(tabId)) return false;
  if (tab.saving || tab.mutating) {
    s.toast('info', 'Wait for the current document operation to finish before exporting a flattened copy.');
    return false;
  }
  if (!tab.editable) {
    s.toast('error', 'This document is view-only and cannot be flattened.');
    return false;
  }
  if (tab.redactions.length > 0) {
    s.toast('error', 'Flattened form export does not apply secure redaction marks. Export or clear those marks first.');
    return false;
  }
  if (tab.form.hasXfa) {
    s.toast('error', 'XFA forms cannot be flattened safely in this version.');
    return false;
  }
  if (tab.form.hasJavaScript) {
    s.toast('error', 'Forms containing JavaScript or actions cannot be flattened safely.');
    return false;
  }
  if (tab.form.fields.length === 0) {
    s.toast('info', 'This PDF has no AcroForm fields to flatten.');
    return false;
  }
  const unsupported = tab.form.fields.find((field) => !field.supported);
  if (unsupported) {
    s.toast('error', `Flattened export is unavailable while “${unsupported.name}” is unsupported: ${unsupported.unsupportedReason ?? 'unsupported field type.'}`);
    return false;
  }
  const choice = await s.confirm(
    'Export a flattened form copy?',
    'The copy will look filled but its form controls will become permanent page content. The open document, source file, unsaved drafts, and annotations remain unchanged; annotations in the copy stay annotations.',
    [
      { id: 'export', label: 'Choose copy location…', primary: true },
      { id: 'cancel', label: 'Cancel' },
    ],
  );
  if (choice !== 'export') return false;
  const suggested = tab.path
    ? tab.path.replace(/\.pdf$/i, ' (flattened).pdf')
    : `${tab.title.replace(/\.pdf$/i, '')} (flattened).pdf`;
  const dialog = await api().savePdfDialog(suggested);
  if (!dialog.ok || !dialog.value) return false;
  const result = await api().flattenFormCopy(tabId, {
    targetPath: dialog.value,
    annotations: tab.annots.map(toAnnotInput),
    formValues: formPatches(tab),
  });
  if (!result.ok) {
    errToast('Flattened export failed', result.error);
    return false;
  }
  const outputPath = result.value.path;
  s.toast('success', `Exported ${outputPath.split(/[\\/]/).pop() ?? 'flattened form copy'}`, {
    label: 'Open',
    run: () => void openPath(outputPath),
  });
  void refreshRecents();
  return true;
}

/**
 * Export a separately named, image-only PDF after burning every pending mark
 * into page pixels. This never modifies or advances the open source session.
 */
export async function exportSecureRedactedCopy(
  tabId: string,
  dpi: SecureRedactionDpi = 200,
  targetPath?: string,
  confirmed = false,
): Promise<boolean> {
  const s = store();
  const tab = s.tabs.find((candidate) => candidate.id === tabId);
  if (!tab) return false;
  const showVerificationReport = s.modal?.kind === 'secure-redaction';
  if (blockForNoteEditor(tabId)) return false;
  if (tab.saving || tab.mutating) {
    s.toast('info', 'Wait for the current document operation to finish before exporting a redacted copy.');
    return false;
  }
  if (!tab.editable) {
    s.toast('error', 'This document is view-only and cannot be securely rasterized in this version.');
    return false;
  }
  if (tab.redactions.length === 0) {
    s.toast('info', 'Choose the Redact tool and drag over at least one region first.');
    return false;
  }
  if (!confirmed) {
    const choice = await s.confirm(
      `Create a secure rasterized copy with ${tab.redactions.length} redaction${tab.redactions.length === 1 ? '' : 's'}?`,
      'Folio rebuilds every page from pixels, burns marked regions black, verifies the new file, and leaves the source untouched. The copy loses selectable/searchable text, vectors, links, forms, comments, metadata, attachments, scripts, accessibility, layers, bookmarks, and signatures. Large or high-resolution documents can produce large files.',
      [
        { id: 'export', label: 'Choose copy location…', primary: true },
        { id: 'cancel', label: 'Cancel' },
      ],
    );
    if (choice !== 'export') return false;
  }

  let outputPath = targetPath;
  if (!outputPath) {
    const suggested = tab.path
      ? tab.path.replace(/\.pdf$/i, ' (secure redacted).pdf')
      : `${tab.title.replace(/\.pdf$/i, '')} (secure redacted).pdf`;
    const dialog = await api().savePdfDialog(suggested);
    if (!dialog.ok || !dialog.value) return false;
    outputPath = dialog.value;
  }

  const marks = tab.redactions.map((mark) => ({ ...mark, rect: { ...mark.rect } }));
  s.patchTab(tabId, { mutating: true });
  try {
    const result = await api().secureRedactedCopy(tabId, {
      targetPath: outputPath,
      redactions: marks,
      dpi,
      annotations: tab.annots.map(toAnnotInput),
      formValues: formPatches(tab),
    });
    if (!result.ok) {
      errToast('Secure redaction export failed', result.error);
      return false;
    }
    const report = result.value.report;
    const size = report.outputBytes >= 1024 * 1024
      ? `${(report.outputBytes / (1024 * 1024)).toFixed(1)} MB`
      : `${Math.ceil(report.outputBytes / 1024)} KB`;
    if (showVerificationReport) {
      useStore.setState({ modal: { kind: 'secure-redaction-report', result: result.value } });
    } else {
      s.toast('success', `Verified secure redacted copy: ${report.pageCount} pages, ${report.redactionCount} regions, ${size}`, {
        label: 'Open',
        run: () => void openPath(result.value.path),
      });
    }
    void refreshRecents();
    return true;
  } catch (error) {
    s.toast('error', `Secure redaction export failed: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  } finally {
    if (store().tabs.some((candidate) => candidate.id === tabId)) s.patchTab(tabId, { mutating: false });
  }
}

// ---- search ----

const searchRuns = new Map<string, number>();

export async function runSearch(tabId: string): Promise<void> {
  const s = store();
  const tab = s.tabs.find((t) => t.id === tabId);
  if (!tab || tab.loadError) return;
  const version = (searchRuns.get(tabId) ?? 0) + 1;
  searchRuns.set(tabId, version);
  const { query, caseSensitive, wholeWord, useRegex, fuzzy, pageFilter } = tab.search;
  const opts = { caseSensitive, wholeWord, useRegex, fuzzy };
  const pages = resolveSearchPages(pageFilter, tab.pageCount);
  const queryError = searchQueryError(query, opts);
  const filterError = typeof pages === 'string' ? pages : null;
  const error = queryError ?? filterError;
  s.patchSearch(tabId, { results: [], current: -1, running: !error, error });
  if (!query) {
    s.patchSearch(tabId, { running: false, error: null });
    return;
  }
  if (error || typeof pages === 'string') {
    return;
  }
  const results: SearchResult[] = [];
  for (let pagePosition = 0; pagePosition < pages.length; pagePosition++) {
    const page = pages[pagePosition]!;
    if (searchRuns.get(tabId) !== version) return; // superseded
    try {
      const pt = await pdf.getPageText(tabId, page);
      for (const m of findMatches(pt.fullText, query, opts)) {
        results.push({ page, start: m.start, end: m.end, snippet: snippetAround(pt.fullText, m) });
      }
    } catch {
      // skip unreadable page
    }
    if (pagePosition % 10 === 9 || pagePosition === pages.length - 1) {
      store().patchSearch(tabId, { results: [...results] });
    }
  }
  if (searchRuns.get(tabId) !== version) return;
  store().patchSearch(tabId, { results, running: false, current: results.length > 0 ? 0 : -1 });
  if (results.length > 0) requestScroll(tabId, results[0]!.page);
  window.folio.smokeEvent('search-done');
}

export function stepSearch(tabId: string, dir: 1 | -1): void {
  const tab = store().tabs.find((t) => t.id === tabId);
  if (!tab || tab.search.results.length === 0) return;
  const n = tab.search.results.length;
  const next = ((tab.search.current + dir) % n + n) % n;
  store().patchSearch(tabId, { current: next });
  requestScroll(tabId, tab.search.results[next]!.page);
}

// ---- tools ----

export async function extractPagesFlow(tabId: string, pages: number[]): Promise<void> {
  const s = store();
  const tab = s.tabs.find((t) => t.id === tabId);
  if (!tab) return;
  const base = (tab.title || 'document').replace(/\.pdf$/i, '');
  const dlg = await api().savePdfDialog(`${base} (pages).pdf`);
  if (!dlg.ok || !dlg.value) return;
  const res = await api().extractPages(tabId, pages, dlg.value);
  if (!res.ok) {
    errToast('Extract failed', res.error);
    return;
  }
  const outPath = res.value.path;
  s.toast('success', `Extracted ${res.value.pageCount} page(s)`, {
    label: 'Open',
    run: () => void openPath(outPath),
  });
}

export function formatRecentTime(r: RecentEntry): string {
  const delta = Date.now() - r.lastOpened;
  const mins = Math.floor(delta / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} d ago`;
  return new Date(r.lastOpened).toLocaleDateString();
}

// ---- Phase 2 jobs ----

export async function refreshJobs(): Promise<void> {
  const res = await api().listJobs();
  if (res.ok) useStore.setState({ jobs: res.value });
}

export async function enqueueJobs(specs: JobSpec[]): Promise<boolean> {
  const res = await api().enqueueJobs(specs);
  if (!res.ok) {
    errToast('Could not queue conversion', res.error);
    return false;
  }
  useStore.setState({ jobs: [...res.value, ...store().jobs.filter((job) => !res.value.some((next) => next.id === job.id))] });
  store().toast('success', `${res.value.length} job${res.value.length === 1 ? '' : 's'} queued`);
  return true;
}

export async function cancelJob(id: string): Promise<void> {
  const res = await api().cancelJob(id);
  if (!res.ok) errToast('Could not cancel job', res.error);
}

export async function retryJob(id: string): Promise<void> {
  const res = await api().retryJob(id);
  if (!res.ok) errToast('Could not retry job', res.error);
}

// ---- boot ----

export async function boot(): Promise<void> {
  const [settings, capabilities, recovery] = await Promise.all([
    api().getSettings(),
    api().getJobCapabilities(),
    api().listRecovery(),
    refreshRecents(),
    refreshJobs(),
  ]);
  if (settings.ok) useStore.setState({ settings: settings.value });
  if (capabilities.ok) useStore.setState({ jobCapabilities: capabilities.value });
  if (!jobSubscriptionReady) {
    jobSubscriptionReady = true;
    api().onJobsChanged((jobs) => useStore.setState({ jobs }));
  }
  if (!recoveryJournalingReady) {
    recoveryJournalingReady = true;
    useStore.subscribe((state, previous) => {
      for (const tab of state.tabs) {
        const prior = previous.tabs.find((candidate) => candidate.id === tab.id);
        if (prior?.annots === tab.annots) continue;
        void api().journalAnnotations(tab.id, tab.annots).then((result) => {
          if (!result.ok) warnRecoveryFailure(result.error.message);
        });
      }
      for (const tab of state.tabs) {
        const prior = previous.tabs.find((candidate) => candidate.id === tab.id);
        if (prior?.redactions === tab.redactions) continue;
        void api().journalRedactions(tab.id, tab.redactions).then((result) => {
          if (!result.ok) warnRecoveryFailure(result.error.message);
        });
      }
      for (const tab of state.tabs) {
        const prior = previous.tabs.find((candidate) => candidate.id === tab.id);
        if (prior?.formDrafts === tab.formDrafts) continue;
        window.clearTimeout(formJournalTimers.get(tab.id));
        const timer = window.setTimeout(() => {
          formJournalTimers.delete(tab.id);
          const current = store().tabs.find((candidate) => candidate.id === tab.id);
          if (current) {
            void api().journalFormValues(tab.id, formPatches(current)).then((result) => {
              if (!result.ok) warnRecoveryFailure(result.error.message);
            });
          }
        }, 350);
        formJournalTimers.set(tab.id, timer);
      }
    });
  }
  if (recovery.ok && recovery.value.length > 0) {
    useStore.setState({ modal: { kind: 'recovery', entries: recovery.value } });
  }
  window.folio.smokeEvent('app-ready');
}
