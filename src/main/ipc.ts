// All main-process IPC handlers. Every handler returns Result<T> so the
// renderer gets typed, user-presentable errors instead of thrown exceptions.
import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import type {
  FlattenFormRequest,
  FormValuePatch,
  JobSpec,
  OcrCorrectionPatch,
  PageOp,
  RedactionMark,
  RecoveryAnnotation,
  Result,
  SaveRequest,
  SecureRedactionRequest,
  SplitSpec,
} from '../shared/models';
import { toErrorInfo, loadPdf, mergeDocuments, readFileBytes, splitDocument, writeFileAtomic } from './engine';
import * as sessions from './sessions';
import * as stores from './stores';
import { log } from './logger';
import type { JobManager } from './jobs/manager';

function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

function handle<T>(channel: string, fn: (...args: never[]) => Promise<T> | T): void {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return ok(await (fn as (...a: unknown[]) => Promise<T>)(...args));
    } catch (e) {
      const info = toErrorInfo(e);
      log('warn', 'ipc.error', { channel, ...info });
      return { ok: false, error: info } satisfies Result<T>;
    }
  });
}

export function registerIpc(getWindow: () => BrowserWindow | null, refreshMenu: () => void, jobs: JobManager): void {
  handle('dialog:openPdfs', async () => {
    const win = getWindow();
    if (!win) return [];
    const res = await dialog.showOpenDialog(win, {
      title: 'Open PDF',
      filters: [{ name: 'PDF documents', extensions: ['pdf'] }],
      properties: ['openFile', 'multiSelections'],
    });
    return res.canceled ? [] : res.filePaths;
  });

  handle('dialog:savePdf', async (defaultName: string) => {
    const win = getWindow();
    if (!win) return null;
    const res = await dialog.showSaveDialog(win, {
      title: 'Save PDF',
      defaultPath: defaultName,
      filters: [{ name: 'PDF documents', extensions: ['pdf'] }],
    });
    return res.canceled || !res.filePath ? null : res.filePath;
  });

  handle('dialog:chooseDir', async () => {
    const win = getWindow();
    if (!win) return null;
    const res = await dialog.showOpenDialog(win, {
      title: 'Choose output folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled ? null : res.filePaths[0] ?? null;
  });

  handle('dialog:openFiles', async (filters: { name: string; extensions: string[] }[]) => {
    const win = getWindow();
    if (!win) return [];
    const res = await dialog.showOpenDialog(win, {
      title: 'Choose files',
      filters,
      properties: ['openFile', 'multiSelections'],
    });
    return res.canceled ? [] : res.filePaths;
  });

  handle('dialog:saveFile', async (defaultName: string, filters: { name: string; extensions: string[] }[]) => {
    const win = getWindow();
    if (!win) return null;
    const res = await dialog.showSaveDialog(win, { title: 'Choose output file', defaultPath: defaultName, filters });
    return res.canceled || !res.filePath ? null : res.filePath;
  });

  handle('session:open', async (filePath: string) => {
    const result = await sessions.openSession(filePath);
    stores.touchRecent(filePath, { pageCount: result.session.pageCount || undefined });
    refreshMenu();
    return result;
  });

  handle('session:close', (id: string) => sessions.closeSession(id));
  handle('session:applyOps', (id: string, ops: PageOp[]) => sessions.applyOps(id, ops));
  handle('session:undo', (id: string) => sessions.undo(id));
  handle('session:redo', (id: string) => sessions.redo(id));
  handle('session:getForms', (id: string) => sessions.getFormInfo(id));

  handle('session:save', async (id: string, req: SaveRequest) => {
    const result = await sessions.saveSession(id, req);
    stores.touchRecent(result.path, { pageCount: result.pageCount });
    refreshMenu();
    return result;
  });
  handle('session:flattenFormCopy', async (id: string, req: FlattenFormRequest) => {
    const result = await sessions.flattenFormCopy(id, req);
    stores.touchRecent(result.path, { pageCount: result.pageCount });
    refreshMenu();
    return result;
  });
  handle('session:secureRedactedCopy', async (id: string, req: SecureRedactionRequest) => {
    const result = await sessions.secureRedactedCopy(id, req);
    stores.touchRecent(result.path, { pageCount: result.report.pageCount });
    refreshMenu();
    return result;
  });

  handle('session:extract', (id: string, pages: number[], target: string) =>
    sessions.extractToFile(id, pages, target),
  );
  handle('session:journalAnnotations', (id: string, annotations: RecoveryAnnotation[]) =>
    sessions.journalAnnotations(id, annotations),
  );
  handle('session:journalFormValues', (id: string, values: FormValuePatch[]) =>
    sessions.journalFormValues(id, values),
  );
  handle('session:journalRedactions', (id: string, redactions: RedactionMark[]) =>
    sessions.journalRedactions(id, redactions),
  );
  handle('recovery:list', () => sessions.listRecoverable());
  handle('recovery:open', (id: string) => sessions.recoverSession(id));
  handle('recovery:discard', (id: string) => sessions.discardRecovery(id));

  handle('tools:merge', async (paths: string[], outPath: string) => {
    const inputs = [];
    for (const p of paths) inputs.push(await readFileBytes(p));
    const doc = await mergeDocuments(inputs);
    await writeFileAtomic(outPath, await doc.save({ useObjectStreams: false }));
    stores.touchRecent(outPath, { pageCount: doc.getPageCount() });
    refreshMenu();
    log('info', 'tools.merge', { count: paths.length, outPath });
    return { path: outPath, pageCount: doc.getPageCount() };
  });

  handle('tools:split', async (filePath: string, spec: SplitSpec, outDir: string) => {
    const doc = await loadPdf(await readFileBytes(filePath));
    const parts = await splitDocument(doc, spec);
    const base = path.basename(filePath, '.pdf');
    const files: string[] = [];
    for (const part of parts) {
      const target = path.join(outDir, `${base}-${part.label}.pdf`);
      await writeFileAtomic(target, await part.doc.save({ useObjectStreams: false }));
      files.push(target);
    }
    log('info', 'tools.split', { filePath, files: files.length });
    return { files };
  });

  handle('recents:get', () => stores.getRecents());
  handle('recents:remove', (p: string) => {
    const r = stores.removeRecent(p);
    refreshMenu();
    return r;
  });
  handle('recents:clear', () => {
    const r = stores.clearRecents();
    refreshMenu();
    return r;
  });
  handle('recents:pin', (p: string, pinned: boolean) => {
    stores.updateRecent(p, { pinned });
    return stores.getRecents();
  });
  handle('recents:position', (p: string, lastPage: number) => {
    stores.updateRecent(p, { lastPage });
  });

  handle('settings:get', () => stores.getSettings());
  handle('settings:set', (patch: Partial<import('../shared/models').Settings>) => stores.setSettings(patch));

  handle('shell:showInFolder', (p: string) => {
    shell.showItemInFolder(p);
  });

  handle('jobs:list', () => jobs.list());
  handle('jobs:enqueue', (specs: JobSpec[]) => jobs.enqueue(specs));
  handle('jobs:cancel', (id: string) => jobs.cancel(id));
  handle('jobs:retry', (id: string) => jobs.retry(id));
  handle('jobs:applyOcrCorrections', (id: string, patches: OcrCorrectionPatch[], targetPath: string) =>
    jobs.applyOcrCorrections(id, patches, targetPath));
  handle('jobs:getOcrTokenCrop', (id: string, tokenId: string) => jobs.getOcrTokenCrop(id, tokenId));
  handle('jobs:capabilities', () => jobs.capabilities());
  jobs.subscribe((records) => {
    getWindow()?.webContents.send('jobs:changed', records);
  });

  ipcMain.on('app:log', (_e, level: 'info' | 'warn' | 'error', event: string, data?: Record<string, unknown>) => {
    log(level, `renderer.${event}`, data);
  });
}
