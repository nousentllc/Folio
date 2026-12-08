// Zustand store: pure UI + document state. IPC-touching logic lives in
// actions.ts; components read state here and call actions.
import { create } from 'zustand';
import type {
  EngineCapability,
  FormDocumentInfo,
  FormValue,
  JobRecord,
  MarkupKind,
  PdfRect,
  RedactionMark,
  RecentEntry,
  RecoveryEntry,
  Settings,
  SecureRedactionResult,
} from '../shared/models';
import type { OutlineNode } from './pdfService';

export type ZoomMode = 'custom' | 'fit-width' | 'fit-page';
export type ViewMode = 'continuous' | 'single' | 'two';
export type Tool = 'select' | MarkupKind | 'note' | 'redact';
export type LeftPanel = 'thumbs' | 'outline' | 'annots';

export interface LocalAnnot {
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

export interface SearchResult {
  page: number;
  start: number;
  end: number;
  snippet: string;
}

export interface SearchUiState {
  open: boolean;
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  useRegex: boolean;
  fuzzy: boolean;
  /** Optional 1-based pages/ranges, for example "1-3,7"; blank means all. */
  pageFilter: string;
  results: SearchResult[];
  current: number;
  running: boolean;
  error: string | null;
}

export const emptySearch = (): SearchUiState => ({
  open: false,
  query: '',
  caseSensitive: false,
  wholeWord: false,
  useRegex: false,
  fuzzy: false,
  pageFilter: '',
  results: [],
  current: -1,
  running: false,
  error: null,
});

export const emptyForm = (): FormDocumentInfo => ({ fields: [], hasXfa: false, hasJavaScript: false });

export interface TabState {
  id: string; // == main-process session id
  title: string;
  path: string | null;
  pageCount: number;
  editable: boolean;
  editableReason?: string;
  /** Blocks renderer mutations while the main process commits a save snapshot. */
  saving: boolean;
  /** Blocks close/save/edit races while a main-process document operation is in flight. */
  mutating: boolean;
  loadError?: string;
  currentPage: number; // 0-based
  scale: number;
  zoomMode: ZoomMode;
  viewMode: ViewMode;
  viewRotation: 0 | 90 | 180 | 270;
  canUndo: boolean;
  canRedo: boolean;
  dirtyOps: boolean;
  annots: LocalAnnot[];
  redoAnnots: LocalAnnot[];
  /** Copy-only secure-redaction instructions; never saved as PDF annotations. */
  redactions: RedactionMark[];
  redoRedactions: RedactionMark[];
  form: FormDocumentInfo;
  /** Only values that differ from the saved PDF baseline. */
  formDrafts: Record<string, FormValue>;
  docVersion: number;
  outline: OutlineNode[] | null;
  search: SearchUiState;
  /** Set to request the viewer scroll to a page (consumed by DocumentView). */
  scrollRequest: { page: number; nonce: number } | null;
}

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error';
  message: string;
  action?: { label: string; run: () => void };
}

export type ConfirmButton = { id: string; label: string; danger?: boolean; primary?: boolean };

export type Modal =
  | { kind: 'merge'; initialPaths?: string[] }
  | { kind: 'split'; path?: string }
  | { kind: 'metadata'; tabId: string }
  | { kind: 'page-overlay'; tabId: string }
  | { kind: 'secure-redaction'; tabId: string }
  | { kind: 'secure-redaction-report'; result: SecureRedactionResult }
  | { kind: 'password'; retry: boolean; resolve: (pwd: string | null) => void }
  | { kind: 'confirm'; title: string; detail?: string; buttons: ConfirmButton[]; resolve: (id: string) => void }
  | { kind: 'note'; tabId: string; annotId: string }
  | { kind: 'insert'; tabId: string; index: number }
  | { kind: 'recovery'; entries: RecoveryEntry[] }
  | { kind: 'ocr-correction'; jobId: string }
  | null;

export const ANNOT_COLORS: [number, number, number][] = [
  [1, 0.8, 0],
  [0.35, 0.78, 0.35],
  [0.35, 0.6, 1],
  [1, 0.45, 0.6],
  [1, 0.6, 0.15],
];

interface AppState {
  tabs: TabState[];
  activeId: string | null;
  recents: RecentEntry[];
  settings: Settings;
  leftPanel: LeftPanel;
  leftPanelOpen: boolean;
  tool: Tool;
  annotColor: [number, number, number];
  organizerOpen: boolean;
  paletteOpen: boolean;
  presentation: boolean;
  conversionOpen: boolean;
  modal: Modal;
  toasts: Toast[];
  jobs: JobRecord[];
  jobCapabilities: { tesseract: EngineCapability; libreOffice: EngineCapability } | null;

  addTab: (tab: TabState) => void;
  removeTab: (id: string) => void;
  setActive: (id: string) => void;
  patchTab: (id: string, patch: Partial<TabState>) => void;
  patchSearch: (id: string, patch: Partial<SearchUiState>) => void;
  addAnnot: (tabId: string, annot: LocalAnnot) => void;
  removeAnnot: (tabId: string, annotId: string) => void;
  undoAnnot: (tabId: string) => void;
  redoAnnot: (tabId: string) => void;
  updateAnnot: (tabId: string, annotId: string, patch: Partial<LocalAnnot>) => void;
  addRedaction: (tabId: string, mark: RedactionMark) => void;
  removeRedaction: (tabId: string, markId: string) => void;
  clearRedactions: (tabId: string) => void;
  undoRedaction: (tabId: string) => void;
  redoRedaction: (tabId: string) => void;
  setFormValue: (tabId: string, fieldName: string, value: FormValue) => void;
  clearFormDrafts: (tabId: string) => void;
  set: (patch: Partial<AppState>) => void;
  toast: (kind: Toast['kind'], message: string, action?: Toast['action']) => void;
  dismissToast: (id: number) => void;
  confirm: (title: string, detail: string | undefined, buttons: ConfirmButton[]) => Promise<string>;
}

let toastSeq = 1;

function sameFormValue(a: FormValue, b: FormValue): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => item === b[index]);
  }
  return a === b;
}

export const useStore = create<AppState>()((set, get) => ({
  tabs: [],
  activeId: null,
  recents: [],
  settings: { theme: 'system', authorName: 'Folio user', schemaVersion: 1 },
  leftPanel: 'thumbs',
  leftPanelOpen: true,
  tool: 'select',
  annotColor: ANNOT_COLORS[0]!,
  organizerOpen: false,
  paletteOpen: false,
  presentation: false,
  conversionOpen: false,
  modal: null,
  toasts: [],
  jobs: [],
  jobCapabilities: null,

  addTab: (tab) => set((s) => ({ tabs: [...s.tabs, tab], activeId: tab.id })),
  removeTab: (id) =>
    set((s) => {
      const tabs = s.tabs.filter((t) => t.id !== id);
      const activeId = s.activeId === id ? (tabs[tabs.length - 1]?.id ?? null) : s.activeId;
      return { tabs, activeId, organizerOpen: tabs.length === 0 ? false : s.organizerOpen };
    }),
  setActive: (id) => set({ activeId: id }),
  patchTab: (id, patch) =>
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) })),
  patchSearch: (id, patch) =>
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === id ? { ...t, search: { ...t.search, ...patch } } : t)),
    })),
  addAnnot: (tabId, annot) =>
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId && !t.saving && !t.mutating ? { ...t, annots: [...t.annots, annot], redoAnnots: [] } : t,
      ),
    })),
  removeAnnot: (tabId, annotId) =>
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId && !t.saving && !t.mutating ? { ...t, annots: t.annots.filter((a) => a.id !== annotId) } : t,
      ),
    })),
  undoAnnot: (tabId) =>
    set((s) => ({
      tabs: s.tabs.map((t) => {
        if (t.id !== tabId || t.saving || t.mutating || t.annots.length === 0) return t;
        const last = t.annots[t.annots.length - 1]!;
        return { ...t, annots: t.annots.slice(0, -1), redoAnnots: [...t.redoAnnots, last] };
      }),
    })),
  redoAnnot: (tabId) =>
    set((s) => ({
      tabs: s.tabs.map((t) => {
        if (t.id !== tabId || t.saving || t.mutating || t.redoAnnots.length === 0) return t;
        const last = t.redoAnnots[t.redoAnnots.length - 1]!;
        return { ...t, redoAnnots: t.redoAnnots.slice(0, -1), annots: [...t.annots, last] };
      }),
    })),
  updateAnnot: (tabId, annotId, patch) =>
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId && !t.saving && !t.mutating
          ? { ...t, annots: t.annots.map((a) => (a.id === annotId ? { ...a, ...patch } : a)) }
          : t,
      ),
    })),
  addRedaction: (tabId, mark) =>
    set((s) => ({
      tabs: s.tabs.map((tab) =>
        tab.id === tabId && !tab.saving && !tab.mutating
          ? { ...tab, redactions: [...tab.redactions, mark], redoRedactions: [] }
          : tab,
      ),
    })),
  removeRedaction: (tabId, markId) =>
    set((s) => ({
      tabs: s.tabs.map((tab) =>
        tab.id === tabId && !tab.saving && !tab.mutating
          ? { ...tab, redactions: tab.redactions.filter((mark) => mark.id !== markId), redoRedactions: [] }
          : tab,
      ),
    })),
  clearRedactions: (tabId) =>
    set((s) => ({
      tabs: s.tabs.map((tab) =>
        tab.id === tabId && !tab.saving && !tab.mutating
          ? { ...tab, redoRedactions: [...tab.redoRedactions, ...tab.redactions], redactions: [] }
          : tab,
      ),
    })),
  undoRedaction: (tabId) =>
    set((s) => ({
      tabs: s.tabs.map((tab) => {
        if (tab.id !== tabId || tab.saving || tab.mutating || tab.redactions.length === 0) return tab;
        const last = tab.redactions[tab.redactions.length - 1]!;
        return { ...tab, redactions: tab.redactions.slice(0, -1), redoRedactions: [...tab.redoRedactions, last] };
      }),
    })),
  redoRedaction: (tabId) =>
    set((s) => ({
      tabs: s.tabs.map((tab) => {
        if (tab.id !== tabId || tab.saving || tab.mutating || tab.redoRedactions.length === 0) return tab;
        const last = tab.redoRedactions[tab.redoRedactions.length - 1]!;
        return { ...tab, redoRedactions: tab.redoRedactions.slice(0, -1), redactions: [...tab.redactions, last] };
      }),
    })),
  setFormValue: (tabId, fieldName, value) =>
    set((s) => ({
      tabs: s.tabs.map((tab) => {
        if (tab.id !== tabId || tab.saving || tab.mutating) return tab;
        const baseline = tab.form.fields.find((field) => field.name === fieldName)?.value;
        const formDrafts = { ...tab.formDrafts };
        if (baseline !== undefined && sameFormValue(baseline, value)) delete formDrafts[fieldName];
        else formDrafts[fieldName] = value;
        return { ...tab, formDrafts };
      }),
    })),
  clearFormDrafts: (tabId) =>
    set((s) => ({ tabs: s.tabs.map((tab) => (tab.id === tabId && !tab.saving && !tab.mutating ? { ...tab, formDrafts: {} } : tab)) })),
  set: (patch) => set(patch),
  toast: (kind, message, action) => {
    const id = toastSeq++;
    set((s) => ({ toasts: [...s.toasts, { id, kind, message, action }] }));
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 9000 : 5000);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  confirm: (title, detail, buttons) =>
    new Promise<string>((resolve) => {
      set({ modal: { kind: 'confirm', title, detail, buttons, resolve } });
    }),
}));

export const activeTab = (s: AppState): TabState | null =>
  s.tabs.find((t) => t.id === s.activeId) ?? null;

export function useActiveTab(): TabState | null {
  return useStore((s) => activeTab(s));
}
