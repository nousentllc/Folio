// Preload: the only bridge between renderer and main. Exposes a typed,
// promise-based API. No Node primitives leak into the page.
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  CommandMessage,
  EngineCapability,
  FlattenFormRequest,
  FormDocumentInfo,
  FormValuePatch,
  JobRecord,
  JobSpec,
  OcrCorrectionPatch,
  OcrCorrectionResult,
  OcrTokenCrop,
  OpsResult,
  PageOp,
  RecentEntry,
  RecoveryAnnotation,
  RecoveryEntry,
  RedactionMark,
  Result,
  SaveRequest,
  SaveResult,
  SessionInfo,
  Settings,
  SplitSpec,
  SecureRedactionRequest,
  SecureRedactionResult,
} from '../shared/models';

const invoke = <T>(channel: string, ...args: unknown[]): Promise<Result<T>> =>
  ipcRenderer.invoke(channel, ...args) as Promise<Result<T>>;

const api = {
  platform: process.platform,

  openPdfsDialog: () => invoke<string[]>('dialog:openPdfs'),
  savePdfDialog: (defaultName: string) => invoke<string | null>('dialog:savePdf', defaultName),
  chooseDirDialog: () => invoke<string | null>('dialog:chooseDir'),
  openFilesDialog: (filters: { name: string; extensions: string[] }[]) =>
    invoke<string[]>('dialog:openFiles', filters),
  saveFileDialog: (defaultName: string, filters: { name: string; extensions: string[] }[]) =>
    invoke<string | null>('dialog:saveFile', defaultName, filters),

  openSession: (path: string) => invoke<{ session: SessionInfo; bytes: Uint8Array }>('session:open', path),
  closeSession: (id: string) => invoke<void>('session:close', id),
  applyOps: (id: string, ops: PageOp[]) => invoke<OpsResult>('session:applyOps', id, ops),
  undo: (id: string) => invoke<OpsResult>('session:undo', id),
  redo: (id: string) => invoke<OpsResult>('session:redo', id),
  getFormInfo: (id: string) => invoke<FormDocumentInfo>('session:getForms', id),
  saveSession: (id: string, req: SaveRequest) => invoke<SaveResult>('session:save', id, req),
  flattenFormCopy: (id: string, req: FlattenFormRequest) =>
    invoke<SaveResult>('session:flattenFormCopy', id, req),
  secureRedactedCopy: (id: string, req: SecureRedactionRequest) =>
    invoke<SecureRedactionResult>('session:secureRedactedCopy', id, req),
  extractPages: (id: string, pages: number[], target: string) =>
    invoke<{ path: string; pageCount: number }>('session:extract', id, pages, target),
  journalAnnotations: (id: string, annotations: RecoveryAnnotation[]) =>
    invoke<void>('session:journalAnnotations', id, annotations),
  journalFormValues: (id: string, values: FormValuePatch[]) =>
    invoke<void>('session:journalFormValues', id, values),
  journalRedactions: (id: string, redactions: RedactionMark[]) =>
    invoke<void>('session:journalRedactions', id, redactions),
  listRecovery: () => invoke<RecoveryEntry[]>('recovery:list'),
  openRecovery: (id: string) =>
    invoke<{
      session: SessionInfo;
      bytes: Uint8Array;
      annotations: RecoveryAnnotation[];
      formValues: FormValuePatch[];
      redactions: RedactionMark[];
    }>('recovery:open', id),
  discardRecovery: (id: string) => invoke<void>('recovery:discard', id),

  mergeFiles: (paths: string[], outPath: string) =>
    invoke<{ path: string; pageCount: number }>('tools:merge', paths, outPath),
  splitFile: (path: string, spec: SplitSpec, outDir: string) =>
    invoke<{ files: string[] }>('tools:split', path, spec, outDir),

  getRecents: () => invoke<RecentEntry[]>('recents:get'),
  removeRecent: (path: string) => invoke<RecentEntry[]>('recents:remove', path),
  clearRecents: () => invoke<RecentEntry[]>('recents:clear'),
  pinRecent: (path: string, pinned: boolean) => invoke<RecentEntry[]>('recents:pin', path, pinned),
  savePosition: (path: string, lastPage: number) => invoke<void>('recents:position', path, lastPage),

  getSettings: () => invoke<Settings>('settings:get'),
  setSettings: (patch: Partial<Settings>) => invoke<Settings>('settings:set', patch),

  showInFolder: (path: string) => invoke<void>('shell:showInFolder', path),

  listJobs: () => invoke<JobRecord[]>('jobs:list'),
  enqueueJobs: (specs: JobSpec[]) => invoke<JobRecord[]>('jobs:enqueue', specs),
  cancelJob: (id: string) => invoke<JobRecord | null>('jobs:cancel', id),
  retryJob: (id: string) => invoke<JobRecord | null>('jobs:retry', id),
  applyOcrCorrections: (id: string, patches: OcrCorrectionPatch[], targetPath: string) =>
    invoke<OcrCorrectionResult>('jobs:applyOcrCorrections', id, patches, targetPath),
  getOcrTokenCrop: (id: string, tokenId: string) =>
    invoke<OcrTokenCrop>('jobs:getOcrTokenCrop', id, tokenId),
  getJobCapabilities: () => invoke<{ tesseract: EngineCapability; libreOffice: EngineCapability }>('jobs:capabilities'),
  onJobsChanged: (cb: (jobs: JobRecord[]) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, jobs: JobRecord[]) => cb(jobs);
    ipcRenderer.on('jobs:changed', listener);
    return () => ipcRenderer.removeListener('jobs:changed', listener);
  },

  getPathForFile: (file: File): string => webUtils.getPathForFile(file),

  onCommand: (cb: (cmd: CommandMessage) => void): void => {
    ipcRenderer.on('command', (_e, cmd: CommandMessage) => cb(cmd));
  },

  onAppCloseRequested: (cb: () => void): (() => void) => {
    const listener = () => cb();
    ipcRenderer.on('app:requestClose', listener);
    return () => ipcRenderer.removeListener('app:requestClose', listener);
  },
  resolveAppClose: (allow: boolean): void => {
    ipcRenderer.send('app:closeResolved', allow);
  },

  smokeEvent: (name: string): void => {
    ipcRenderer.send('smoke:event', name);
  },

  log: (level: 'info' | 'warn' | 'error', event: string, data?: Record<string, unknown>): void => {
    ipcRenderer.send('app:log', level, event, data);
  },
};

export type FolioApi = typeof api;

contextBridge.exposeInMainWorld('folio', api);
