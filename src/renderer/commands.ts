// Command registry: single source of truth for every invokable action.
// Menus (main process), keyboard shortcuts, the command palette, and the
// smoke harness all dispatch through runCommand().
import * as actions from './actions';
import { activeTab, useStore, type ViewMode } from './store';

export interface Command {
  id: string;
  title: string;
  shortcut?: string;
  hidden?: boolean;
  run: (arg?: string) => void;
}

const s = () => useStore.getState();
const tab = () => activeTab(useStore.getState());

function withTab(fn: (tabId: string) => void): () => void {
  return () => {
    const t = tab();
    if (t) fn(t.id);
  };
}

function setZoom(mult: number): void {
  const t = tab();
  if (!t) return;
  const next = Math.min(6, Math.max(0.2, t.scale * mult));
  s().patchTab(t.id, { scale: next, zoomMode: 'custom' });
}

function setViewMode(mode: ViewMode): void {
  const t = tab();
  if (t) s().patchTab(t.id, { viewMode: mode });
}

const mod = window.folio?.platform === 'darwin' ? '⌘' : 'Ctrl+';

export const commands: Command[] = [
  { id: 'open', title: 'Open PDF…', shortcut: `${mod}O`, run: () => void actions.openViaDialog() },
  { id: 'open-path', title: 'Open file at path', hidden: true, run: (arg) => arg && void actions.openPath(arg) },
  { id: 'save-as', title: 'Save As…', shortcut: `${mod}⇧S`, run: withTab((id) => void actions.saveAs(id)) },
  { id: 'save-overwrite', title: 'Save (overwrite original)…', shortcut: `${mod}S`, run: withTab((id) => void actions.saveOverwrite(id)) },
  { id: 'close-tab', title: 'Close tab', shortcut: `${mod}W`, run: withTab((id) => void actions.closeTab(id)) },
  { id: 'merge', title: 'Merge files into one PDF…', run: () => useStore.setState({ modal: { kind: 'merge' } }) },
  { id: 'split', title: 'Split a PDF into parts…', run: () => useStore.setState({ modal: { kind: 'split', path: tab()?.path ?? undefined } }) },
  { id: 'conversion-center', title: 'Open Conversion Center…', run: () => useStore.setState({ conversionOpen: true }) },
  { id: 'ocr', title: 'OCR current document…', run: () => useStore.setState({ conversionOpen: true }) },
  { id: 'organizer', title: 'Organize pages (reorder, rotate, delete…)', shortcut: `${mod}⇧O`, run: withTab(() => useStore.setState({ organizerOpen: true })) },
  { id: 'extract', title: 'Extract pages…', run: withTab(() => useStore.setState({ organizerOpen: true })) },
  { id: 'doc-properties', title: 'Document properties…', run: withTab((id) => useStore.setState({ modal: { kind: 'metadata', tabId: id } })) },
  { id: 'page-overlays', title: 'Add header, footer, page numbers, or watermark…', run: withTab((id) => useStore.setState({ modal: { kind: 'page-overlay', tabId: id } })) },
  { id: 'secure-redaction', title: 'Security: export secure rasterized redacted copy…', run: withTab((id) => useStore.setState({ modal: { kind: 'secure-redaction', tabId: id } })) },
  { id: 'form-revert', title: 'Forms: revert unsaved field edits', run: withTab((id) => void actions.revertFormEdits(id)) },
  { id: 'form-clear', title: 'Forms: clear supported fields…', run: withTab((id) => void actions.clearFormFields(id)) },
  { id: 'form-flatten-copy', title: 'Forms: export flattened copy…', run: withTab((id) => void actions.exportFlattenedFormCopy(id)) },
  { id: 'find', title: 'Find in document', shortcut: `${mod}F`, run: withTab((id) => s().patchSearch(id, { open: true })) },
  { id: 'find-next', title: 'Find next', shortcut: `${mod}G`, run: withTab((id) => actions.stepSearch(id, 1)) },
  { id: 'find-prev', title: 'Find previous', shortcut: `${mod}⇧G`, run: withTab((id) => actions.stepSearch(id, -1)) },
  { id: 'zoom-in', title: 'Zoom in', shortcut: `${mod}+`, run: () => setZoom(1.2) },
  { id: 'zoom-out', title: 'Zoom out', shortcut: `${mod}-`, run: () => setZoom(1 / 1.2) },
  { id: 'zoom-actual', title: 'Actual size (100%)', shortcut: `${mod}0`, run: withTab((id) => s().patchTab(id, { scale: 1, zoomMode: 'custom' })) },
  { id: 'fit-width', title: 'Fit width', shortcut: `${mod}1`, run: withTab((id) => s().patchTab(id, { zoomMode: 'fit-width' })) },
  { id: 'fit-page', title: 'Fit page', shortcut: `${mod}2`, run: withTab((id) => s().patchTab(id, { zoomMode: 'fit-page' })) },
  { id: 'view-continuous', title: 'View: continuous scrolling', run: () => setViewMode('continuous') },
  { id: 'view-single', title: 'View: single page', run: () => setViewMode('single') },
  { id: 'view-two', title: 'View: two pages', run: () => setViewMode('two') },
  { id: 'view-presentation', title: 'Presentation mode', shortcut: `${mod}⇧F`, run: withTab(() => useStore.setState({ presentation: true })) },
  { id: 'rotate-view', title: 'Rotate view 90° (display only, not saved)', run: withTab((id) => {
      const t = tab();
      if (t) s().patchTab(id, { viewRotation: ((t.viewRotation + 90) % 360) as 0 | 90 | 180 | 270 });
    }) },
  { id: 'toggle-sidebar', title: 'Toggle sidebar', shortcut: `${mod}B`, run: () => useStore.setState((st) => ({ leftPanelOpen: !st.leftPanelOpen })) },
  { id: 'toggle-theme', title: 'Toggle dark / light mode', run: () => {
      const cur = s().settings.theme;
      const resolved = cur === 'system'
        ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
        : cur;
      const next = resolved === 'dark' ? 'light' : 'dark';
      void window.folio.setSettings({ theme: next }).then((r) => {
        if (r.ok) useStore.setState({ settings: r.value });
      });
    } },
  { id: 'next-page', title: 'Next page', run: withTab((id) => {
      const t = tab()!;
      if (t.currentPage < t.pageCount - 1) actions.requestScroll(id, t.currentPage + 1);
    }) },
  { id: 'prev-page', title: 'Previous page', run: withTab((id) => {
      const t = tab()!;
      if (t.currentPage > 0) actions.requestScroll(id, t.currentPage - 1);
    }) },
  { id: 'next-tab', title: 'Next tab', shortcut: 'Ctrl+Tab', run: () => cycleTab(1) },
  { id: 'prev-tab', title: 'Previous tab', shortcut: 'Ctrl+⇧Tab', run: () => cycleTab(-1) },
  { id: 'palette', title: 'Command palette', shortcut: `${mod}K`, run: () => useStore.setState((st) => ({ paletteOpen: !st.paletteOpen })) },
  { id: 'undo-edit', title: 'Undo document edit', run: withTab((id) => actions.undo(id)) },
  { id: 'redo-edit', title: 'Redo document edit', run: withTab((id) => actions.redo(id)) },

  // Smoke-harness hooks (hidden; harmless in normal use)
  { id: 'smoke-search', title: 'smoke: search', hidden: true, run: withTab((id) => {
      s().patchSearch(id, { open: true, query: 'agreemnt', fuzzy: true, useRegex: false, pageFilter: '1-2' });
      void actions.runSearch(id).then(() => {
        const results = s().tabs.find((item) => item.id === id)?.search.results ?? [];
        const valid = results.length > 0 && results.every((result) => result.page === 0 || result.page === 1);
        window.folio.smokeEvent(valid ? 'search-advanced-done' : 'search-advanced-failed');
      });
    }) },
  { id: 'smoke-annotate', title: 'smoke: annotate', hidden: true, run: withTab((id) => {
      s().addAnnot(id, {
        id: `smoke-${Date.now()}`,
        kind: 'highlight',
        pageIndex: 0,
        rects: [{ x: 72, y: 640, w: 260, h: 46 }],
        color: [1, 0.8, 0],
        opacity: 0.45,
        author: s().settings.authorName,
        createdAt: Date.now(),
      });
      window.folio.smokeEvent('annotated');
    }) },
  { id: 'smoke-note-command-guard', title: 'smoke: preserve open note editor', hidden: true, run: withTab((id) => {
      const annotId = `smoke-note-${Date.now()}`;
      s().addAnnot(id, {
        id: annotId,
        kind: 'note',
        pageIndex: 0,
        rects: [{ x: 72, y: 600, w: 0, h: 0 }],
        color: [1, 0.8, 0],
        opacity: 1,
        contents: '',
        author: s().settings.authorName,
        createdAt: Date.now(),
      });
      useStore.setState({ modal: { kind: 'note', tabId: id, annotId } });
      window.setTimeout(() => {
        const textarea = document.querySelector<HTMLTextAreaElement>('.modal textarea');
        if (textarea) {
          textarea.value = 'Unsaved local note text';
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
        }
        runCommand('doc-properties');
        window.setTimeout(() => {
          const modal = s().modal;
          const retained = modal?.kind === 'note' && modal.annotId === annotId
            && document.querySelector<HTMLTextAreaElement>('.modal textarea')?.value === 'Unsaved local note text';
          s().removeAnnot(id, annotId);
          useStore.setState({ modal: null, toasts: [] });
          window.folio.smokeEvent(retained ? 'note-command-guarded' : 'note-command-lost');
        }, 100);
      }, 100);
    }) },
  { id: 'smoke-save', title: 'smoke: ops + save', hidden: true, run: (arg) => {
      if (!arg) return;
      void (async () => {
        const t = tab();
        if (!t) return;
        const opsOk = await actions.applyOps(t.id, [{ type: 'rotate', pages: [0], delta: 90 }]);
        const saveOk = opsOk && (await actions.saveToPath(t.id, arg, false));
        window.folio.smokeEvent(saveOk ? 'saved' : 'save-failed');
      })();
    } },
  { id: 'smoke-phase2', title: 'smoke: OCR job', hidden: true, run: (arg) => {
      if (!arg) return;
      void (async () => {
        try {
          const parsed = JSON.parse(arg) as { inputPath: string; outputPath: string };
          const queued = await actions.enqueueJobs([{
            kind: 'ocr',
            inputPath: parsed.inputPath,
            outputPath: parsed.outputPath,
            language: 'eng',
            dpi: 200,
            skipTextPages: true,
            autoOrient: true,
            deskew: true,
          }]);
          if (!queued) {
            window.folio.smokeEvent('phase2-failed');
            return;
          }
          const inspect = () => useStore.getState().jobs.find((job) =>
            job.spec.kind === 'ocr' && job.spec.outputPath === parsed.outputPath,
          );
          const finishIfReady = (job: ReturnType<typeof inspect>, unsubscribe: () => void) => {
            if (!job || !['succeeded', 'failed', 'canceled'].includes(job.state)) return;
            unsubscribe();
            window.folio.smokeEvent(job.state === 'succeeded' ? 'phase2-complete' : 'phase2-failed');
          };
          const unsubscribe = useStore.subscribe((state) => {
            finishIfReady(state.jobs.find((job) =>
              job.spec.kind === 'ocr' && job.spec.outputPath === parsed.outputPath,
            ), unsubscribe);
          });
          finishIfReady(inspect(), unsubscribe);
        } catch {
          window.folio.smokeEvent('phase2-failed');
        }
      })();
    } },
  { id: 'smoke-ocr-review', title: 'smoke: open OCR review', hidden: true, run: () => {
      const job = useStore.getState().jobs.find((item) => item.state === 'succeeded' && item.report?.ocrReview);
      if (!job) {
        window.folio.smokeEvent('ocr-review-failed');
        return;
      }
      useStore.setState({ modal: { kind: 'ocr-correction', jobId: job.id } });
      window.setTimeout(() => window.folio.smokeEvent('ocr-review-open'), 150);
    } },
  { id: 'smoke-ocr-correct', title: 'smoke: apply OCR correction', hidden: true, run: (arg) => {
      if (!arg) return;
      void (async () => {
        const job = useStore.getState().jobs.find((item) => item.state === 'succeeded' && item.report?.ocrReview);
        const token = job?.report?.ocrReview?.pages.flatMap((page) => page.tokens)
          .find((item) => /parcel/i.test(item.text));
        if (!job || !token) {
          window.folio.smokeEvent('ocr-correction-failed');
          return;
        }
        const result = await window.folio.applyOcrCorrections(job.id, [{ tokenId: token.id, text: 'RECTIFIED' }], arg);
        if (result.ok) useStore.setState({ modal: null });
        window.folio.smokeEvent(result.ok ? 'ocr-correction-complete' : 'ocr-correction-failed');
      })();
    } },
  { id: 'smoke-open-forms', title: 'smoke: open AcroForm fixture', hidden: true, run: (arg) => {
      if (!arg) return;
      void (async () => {
        useStore.setState({ conversionOpen: false, organizerOpen: false, paletteOpen: false, modal: null, leftPanelOpen: false, tool: 'select', toasts: [] });
        await actions.openPath(arg);
        const opened = tab();
        if (opened) s().patchTab(opened.id, { viewMode: 'single', zoomMode: 'fit-page', currentPage: 0 });
        useStore.setState({ conversionOpen: false });
        window.folio.smokeEvent(opened?.path === arg ? 'forms-opened' : 'forms-open-failed');
      })();
    } },
  { id: 'smoke-forms-fill', title: 'smoke: fill AcroForm controls', hidden: true, run: () => {
      const setText = (name: string, value: string) => {
        const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`);
        if (!input) return false;
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      };
      const nameOk = setText('applicant.name', 'Grace Hopper');
      const notesOk = setText('applicant.notes', 'Verified locally in Folio.');
      const accepted = document.querySelector<HTMLInputElement>('[name="terms.accepted"]');
      if (accepted) {
        accepted.checked = true;
        accepted.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const radios = document.querySelectorAll<HTMLInputElement>('[name="contact.method"]');
      const phone = radios.item(1);
      if (phone) {
        phone.checked = true;
        phone.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const state = document.querySelector<HTMLSelectElement>('[name="address.state"]');
      if (state) {
        state.value = 'Texas';
        state.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const interests = document.querySelector<HTMLSelectElement>('[name="interests"]');
      if (interests) {
        for (const option of interests.options) option.selected = option.value === 'Operations';
        interests.dispatchEvent(new Event('input', { bubbles: true }));
      }
      window.setTimeout(() => {
        const t = tab();
        const drafts = t?.formDrafts ?? {};
        const valid = nameOk && notesOk && accepted?.checked === true && phone?.checked === true &&
          state?.value === 'Texas' && drafts['applicant.name'] === 'Grace Hopper' &&
          drafts['terms.accepted'] === true && drafts['contact.method'] === 'Phone' &&
          Array.isArray(drafts['address.state']) && drafts['address.state'].includes('Texas') &&
          Array.isArray(drafts.interests) && drafts.interests.includes('Operations');
        window.folio.smokeEvent(valid ? 'forms-filled' : 'forms-fill-failed');
      }, 150);
    } },
  { id: 'smoke-forms-save', title: 'smoke: save completed AcroForm', hidden: true, run: (arg) => {
      if (!arg) return;
      void (async () => {
        const t = tab();
        const saved = t ? await actions.saveToPath(t.id, arg, false) : false;
        const current = tab();
        const clean = current?.path === arg && Object.keys(current.formDrafts).length === 0;
        window.setTimeout(() => {
          window.folio.smokeEvent(saved && clean ? 'forms-save-complete' : 'forms-save-failed');
        }, 100);
      })();
    } },
  { id: 'smoke-forms-reopen', title: 'smoke: reopen completed AcroForm', hidden: true, run: (arg) => {
      if (!arg) return;
      void (async () => {
        const current = tab();
        if (current) await actions.closeTab(current.id);
        await actions.openPath(arg);
        const opened = tab();
        if (opened) s().patchTab(opened.id, { viewMode: 'single', zoomMode: 'fit-page', currentPage: 0 });
        window.setTimeout(() => {
          const reopened = tab();
          const values = new Map(reopened?.form.fields.map((field) => [field.name, field.value]) ?? []);
          const valid = values.get('applicant.name') === 'Grace Hopper' && values.get('terms.accepted') === true &&
            values.get('contact.method') === 'Phone' && Array.isArray(values.get('address.state')) &&
            (values.get('address.state') as string[]).includes('Texas') && Object.keys(reopened?.formDrafts ?? {}).length === 0;
          window.folio.smokeEvent(valid ? 'forms-reopened' : 'forms-reopen-failed');
        }, 500);
      })();
    } },
  { id: 'smoke-forms-clear', title: 'smoke: clear supported form fields', hidden: true, run: withTab((id) => {
      void actions.clearFormFields(id).then(() => {
        const current = tab();
        const drafts = current?.formDrafts ?? {};
        const valid = drafts['applicant.name'] === '' && drafts['applicant.notes'] === '' &&
          drafts['terms.accepted'] === false && drafts['contact.method'] === '' &&
          Array.isArray(drafts['address.state']) && drafts['address.state'].length === 0 &&
          Array.isArray(drafts.interests) && drafts.interests.length === 0 && drafts['record.id'] === undefined;
        window.folio.smokeEvent(valid ? 'forms-cleared' : 'forms-clear-failed');
      });
      window.setTimeout(() => {
        const button = [...document.querySelectorAll<HTMLButtonElement>('.modal-actions button')]
          .find((candidate) => candidate.textContent?.includes('Clear fields'));
        button?.click();
      }, 100);
    }) },
  { id: 'smoke-forms-revert', title: 'smoke: revert form fields to saved values', hidden: true, run: withTab((id) => {
      void actions.revertFormEdits(id).then(() => {
        window.setTimeout(() => {
          const current = tab();
          const values = new Map(current?.form.fields.map((field) => [field.name, field.value]) ?? []);
          const valid = Object.keys(current?.formDrafts ?? {}).length === 0 &&
            values.get('applicant.name') === 'Grace Hopper' && values.get('terms.accepted') === true &&
            values.get('contact.method') === 'Phone';
          window.folio.smokeEvent(valid ? 'forms-reverted' : 'forms-revert-failed');
        }, 300);
      });
      window.setTimeout(() => {
        const button = [...document.querySelectorAll<HTMLButtonElement>('.modal-actions button')]
          .find((candidate) => candidate.textContent?.includes('Revert edits'));
        button?.click();
      }, 100);
    }) },
  { id: 'smoke-forms-flatten', title: 'smoke: export flattened form copy', hidden: true, run: (arg) => {
      if (!arg) return;
      void (async () => {
        const current = tab();
        if (!current) return;
        const sourcePath = current.path;
        const drafts = Object.entries(current.formDrafts).map(([name, value]) => ({ name, value }));
        const result = await window.folio.flattenFormCopy(current.id, {
          targetPath: arg,
          annotations: current.annots.map(actions.toAnnotInput),
          formValues: drafts,
        });
        const after = tab();
        const retained = after?.path === sourcePath && Object.keys(after.formDrafts).length === drafts.length && drafts.length > 0;
        window.folio.smokeEvent(result.ok && retained ? 'forms-flattened' : 'forms-flatten-failed');
      })();
    } },
  { id: 'smoke-open-page-overlay', title: 'smoke: open page decoration dialog', hidden: true, run: (arg) => {
      if (!arg) return;
      void (async () => {
        useStore.setState({ conversionOpen: false, organizerOpen: false, paletteOpen: false, modal: null, leftPanelOpen: false, tool: 'select', toasts: [] });
        await actions.openPath(arg);
        const opened = tab();
        if (!opened) {
          window.folio.smokeEvent('page-overlay-open-failed');
          return;
        }
        s().patchTab(opened.id, { viewMode: 'single', zoomMode: 'fit-page', currentPage: 0 });
        useStore.setState({ modal: { kind: 'page-overlay', tabId: opened.id } });
        window.setTimeout(() => window.folio.smokeEvent('page-overlay-opened'), 300);
      })();
    } },
  { id: 'smoke-add-page-overlay', title: 'smoke: add and save page decoration', hidden: true, run: (arg) => {
      if (!arg) return;
      void (async () => {
        const parsed = JSON.parse(arg) as { outputPath: string };
        const current = tab();
        if (!current) return;
        useStore.setState({ modal: null });
        const applied = await actions.applyOps(current.id, [{
          type: 'addTextOverlay',
          spec: {
            pages: [0, 5, 8],
            template: 'FOLIO REVIEW - {page}/{pages} - {filename}',
            filename: current.title,
            placement: 'center',
            fontSize: 32,
            color: [0.72, 0.12, 0.16],
            opacity: 0.32,
            displayRotation: 45,
            margin: 24,
          },
        }]);
        const saved = applied && await actions.saveToPath(current.id, parsed.outputPath, false);
        const after = tab();
        if (saved && after) {
          s().patchTab(after.id, { viewMode: 'single', zoomMode: 'fit-page', currentPage: 8 });
          actions.requestScroll(after.id, 8);
        }
        window.setTimeout(() => window.folio.smokeEvent(saved ? 'page-overlay-saved' : 'page-overlay-save-failed'), 900);
      })().catch(() => window.folio.smokeEvent('page-overlay-save-failed'));
    } },
  { id: 'smoke-redaction-mark', title: 'smoke: mark secure redaction on rotated page', hidden: true, run: () => {
      void (async () => {
        const current = tab();
        if (!current) return;
        useStore.setState({ modal: null, organizerOpen: false, paletteOpen: false, conversionOpen: false, leftPanel: 'annots', leftPanelOpen: true, tool: 'redact' });
        const mark = { id: 'smoke-redaction-page-9', pageIndex: 8, rect: { x: 48, y: 700, w: 210, h: 58 } };
        s().addRedaction(current.id, mark);
        const journaled = await window.folio.journalRedactions(current.id, [mark]);
        s().patchTab(current.id, { viewMode: 'single', zoomMode: 'fit-page', currentPage: 8 });
        actions.requestScroll(current.id, 8);
        window.setTimeout(() => window.folio.smokeEvent(journaled.ok ? 'redaction-marked' : 'redaction-mark-failed'), 800);
      })().catch(() => window.folio.smokeEvent('redaction-mark-failed'));
    } },
  { id: 'smoke-redaction-confirm', title: 'smoke: open secure redaction confirmation', hidden: true, run: () => {
      const current = tab();
      if (!current) return;
      useStore.setState({ modal: { kind: 'secure-redaction', tabId: current.id } });
      window.setTimeout(() => window.folio.smokeEvent('redaction-confirmed-ui'), 300);
    } },
  { id: 'smoke-redaction-export', title: 'smoke: export secure redacted copy', hidden: true, run: (arg) => {
      if (!arg) return;
      void (async () => {
        const current = tab();
        const exported = current ? await actions.exportSecureRedactedCopy(current.id, 144, arg, true) : false;
        const reportOpen = s().modal?.kind === 'secure-redaction-report';
        window.folio.smokeEvent(exported && reportOpen ? 'redaction-exported' : 'redaction-export-failed');
      })().catch(() => window.folio.smokeEvent('redaction-export-failed'));
    } },
  { id: 'smoke-redaction-reopen', title: 'smoke: reopen and search secure redacted copy', hidden: true, run: (arg) => {
      if (!arg) return;
      void (async () => {
        useStore.setState({ modal: null, tool: 'select', leftPanelOpen: false });
        await actions.openPath(arg);
        const opened = tab();
        if (!opened || opened.path !== arg) {
          window.folio.smokeEvent('redaction-reopen-failed');
          return;
        }
        s().patchTab(opened.id, { viewMode: 'single', zoomMode: 'fit-page', currentPage: 8 });
        s().patchSearch(opened.id, { open: true, query: 'SECTION 9', fuzzy: false, useRegex: false });
        await actions.runSearch(opened.id);
        const after = tab();
        window.folio.smokeEvent(after?.id === opened.id && after.search.results.length === 0 ? 'redaction-reopened' : 'redaction-reopen-failed');
      })().catch(() => window.folio.smokeEvent('redaction-reopen-failed'));
    } },
];

function cycleTab(dir: 1 | -1): void {
  const st = s();
  if (st.tabs.length < 2 || !st.activeId) return;
  const idx = st.tabs.findIndex((t) => t.id === st.activeId);
  const next = (idx + dir + st.tabs.length) % st.tabs.length;
  st.setActive(st.tabs[next]!.id);
}

export function runCommand(id: string, arg?: string): void {
  const modal = s().modal;
  if (modal?.kind === 'note' && actions.blockForNoteEditor(modal.tabId)) return;
  if (modal?.kind === 'secure-redaction' && !id.startsWith('smoke-')) {
    s().toast('info', 'Finish or cancel the secure redaction dialog before running another command.');
    return;
  }
  const cmd = commands.find((c) => c.id === id);
  if (!cmd) {
    window.folio.log('warn', 'command.unknown', { id });
    return;
  }
  cmd.run(arg);
}
