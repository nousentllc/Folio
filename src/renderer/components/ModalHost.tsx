// All modal dialogs: merge, split, document properties, password prompt,
// generic confirm, and sticky-note editor. One host, one overlay.
import { useEffect, useRef, useState } from 'react';
import type { OcrCorrectionPatch, SecureRedactionDpi, SplitSpec, TextOverlayPlacement } from '../../shared/models';
import { parsePageRanges } from '../../shared/pageRanges';
import { openPath, applyOps, exportSecureRedactedCopy, recoverEntry } from '../actions';
import * as pdf from '../pdfService';
import { useStore, type Modal } from '../store';
import { Icon } from './Icon';

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}

// ---------- Merge ----------

function MergeDialog({ initialPaths }: { initialPaths?: string[] }): JSX.Element {
  const [paths, setPaths] = useState<string[]>(initialPaths ?? []);
  const [busy, setBusy] = useState(false);
  const s = useStore.getState();

  const addFiles = async () => {
    const res = await window.folio.openPdfsDialog();
    if (res.ok) setPaths((p) => [...p, ...res.value.filter((v) => !p.includes(v))]);
  };

  const move = (i: number, dir: -1 | 1) => {
    setPaths((p) => {
      const next = [...p];
      const j = i + dir;
      if (j < 0 || j >= next.length) return p;
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  };

  const runMerge = async () => {
    const dlg = await window.folio.savePdfDialog('merged.pdf');
    if (!dlg.ok || !dlg.value) return;
    setBusy(true);
    const res = await window.folio.mergeFiles(paths, dlg.value);
    setBusy(false);
    if (!res.ok) {
      s.toast('error', `Merge failed: ${res.error.message}`);
      return;
    }
    useStore.setState({ modal: null });
    const merged = res.value.path;
    s.toast('success', `Merged ${paths.length} files (${res.value.pageCount} pages)`, {
      label: 'Open',
      run: () => void openPath(merged),
    });
  };

  return (
    <div className="modal">
      <h2>Merge PDFs</h2>
      <p className="modal-sub">Files are combined in the order below into a new document. Originals are untouched.</p>
      <div className="merge-list">
        {paths.map((p, i) => (
          <div key={p} className="merge-item">
            <span className="merge-name" title={p}>
              {i + 1}. {baseName(p)}
            </span>
            <button className="icon-btn small" onClick={() => move(i, -1)} disabled={i === 0} title="Move up">↑</button>
            <button className="icon-btn small" onClick={() => move(i, 1)} disabled={i === paths.length - 1} title="Move down">↓</button>
            <button className="icon-btn small" onClick={() => setPaths((x) => x.filter((v) => v !== p))} title="Remove">
              <Icon name="close" size={11} />
            </button>
          </div>
        ))}
        {paths.length === 0 && <div className="panel-empty">No files yet.</div>}
      </div>
      <div className="modal-row">
        <button className="text-btn" onClick={() => void addFiles()}>+ Add files…</button>
      </div>
      <div className="modal-actions">
        <button className="text-btn" onClick={() => useStore.setState({ modal: null })}>Cancel</button>
        <button className="text-btn primary" disabled={paths.length < 2 || busy} onClick={() => void runMerge()}>
          {busy ? 'Merging…' : 'Merge & save…'}
        </button>
      </div>
    </div>
  );
}

// ---------- Split ----------

function SplitDialog({ path }: { path?: string }): JSX.Element {
  const [file, setFile] = useState<string | null>(path ?? null);
  const [mode, setMode] = useState<'everyN' | 'ranges'>('everyN');
  const [n, setN] = useState('1');
  const [ranges, setRanges] = useState('');
  const [busy, setBusy] = useState(false);
  const s = useStore.getState();

  const pick = async () => {
    const res = await window.folio.openPdfsDialog();
    if (res.ok && res.value[0]) setFile(res.value[0]);
  };

  const runSplit = async () => {
    if (!file) return;
    const spec: SplitSpec =
      mode === 'everyN' ? { mode: 'everyN', n: parseInt(n, 10) || 0 } : { mode: 'ranges', ranges };
    const dir = await window.folio.chooseDirDialog();
    if (!dir.ok || !dir.value) return;
    setBusy(true);
    const res = await window.folio.splitFile(file, spec, dir.value);
    setBusy(false);
    if (!res.ok) {
      s.toast('error', `Split failed: ${res.error.message}`);
      return;
    }
    useStore.setState({ modal: null });
    const outDir = dir.value;
    s.toast('success', `Created ${res.value.files.length} file(s)`, {
      label: 'Show in folder',
      run: () => void window.folio.showInFolder(res.ok ? res.value.files[0] ?? outDir : outDir),
    });
  };

  return (
    <div className="modal">
      <h2>Split PDF</h2>
      <div className="modal-row">
        <button className="text-btn" onClick={() => void pick()}>
          {file ? baseName(file) : 'Choose file…'}
        </button>
      </div>
      <div className="modal-row radio-row">
        <label>
          <input type="radio" checked={mode === 'everyN'} onChange={() => setMode('everyN')} /> Every
          <input className="mini-input" value={n} onChange={(e) => setN(e.target.value)} disabled={mode !== 'everyN'} />
          page(s)
        </label>
      </div>
      <div className="modal-row radio-row">
        <label>
          <input type="radio" checked={mode === 'ranges'} onChange={() => setMode('ranges')} /> Ranges
          <input
            className="range-input"
            placeholder="e.g. 1-3, 4-10, 11-"
            value={ranges}
            onChange={(e) => setRanges(e.target.value)}
            disabled={mode !== 'ranges'}
          />
        </label>
      </div>
      <p className="modal-sub">Each range becomes its own file, written to a folder you choose.</p>
      <div className="modal-actions">
        <button className="text-btn" onClick={() => useStore.setState({ modal: null })}>Cancel</button>
        <button
          className="text-btn primary"
          disabled={!file || busy || (mode === 'ranges' && ranges.trim() === '')}
          onClick={() => void runSplit()}
        >
          {busy ? 'Splitting…' : 'Split & save…'}
        </button>
      </div>
    </div>
  );
}

// ---------- Document properties ----------

function MetadataDialog({ tabId }: { tabId: string }): JSX.Element {
  const tab = useStore((s) => s.tabs.find((t) => t.id === tabId));
  const [info, setInfo] = useState<pdf.DocInfo | null>(null);
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [subject, setSubject] = useState('');
  const [keywords, setKeywords] = useState('');

  useEffect(() => {
    void pdf.getDocInfo(tabId).then((i) => {
      setInfo(i);
      setTitle(i.title ?? '');
      setAuthor(i.author ?? '');
      setSubject(i.subject ?? '');
      setKeywords(i.keywords ?? '');
    }).catch(() => setInfo({}));
  }, [tabId]);

  const apply = async () => {
    const ok = await applyOps(tabId, [
      { type: 'setMetadata', meta: { title, author, subject, keywords } },
    ]);
    if (ok) useStore.setState({ modal: null });
  };

  return (
    <div className="modal">
      <h2>Document properties</h2>
      {info === null ? (
        <div className="panel-empty">Reading metadata…</div>
      ) : (
        <>
          <div className="meta-grid">
            <label>Title</label>
            <input value={title} onChange={(e) => setTitle(e.target.value)} disabled={!tab?.editable || tab.saving || tab.mutating} />
            <label>Author</label>
            <input value={author} onChange={(e) => setAuthor(e.target.value)} disabled={!tab?.editable || tab.saving || tab.mutating} />
            <label>Subject</label>
            <input value={subject} onChange={(e) => setSubject(e.target.value)} disabled={!tab?.editable || tab.saving || tab.mutating} />
            <label>Keywords</label>
            <input value={keywords} onChange={(e) => setKeywords(e.target.value)} disabled={!tab?.editable || tab.saving || tab.mutating} />
            <label>Producer</label>
            <span className="meta-ro">{info.producer ?? '—'}</span>
            <label>Creator</label>
            <span className="meta-ro">{info.creator ?? '—'}</span>
            <label>Created</label>
            <span className="meta-ro">{info.creationDate ?? '—'}</span>
            <label>Modified</label>
            <span className="meta-ro">{info.modDate ?? '—'}</span>
          </div>
          <p className="modal-sub">Changes are applied as a document edit and written when you save.</p>
        </>
      )}
      <div className="modal-actions">
        <button className="text-btn" onClick={() => useStore.setState({ modal: null })}>Close</button>
        {tab?.editable && (
          <button className="text-btn primary" disabled={tab.saving || tab.mutating} onClick={() => void apply()}>Apply changes</button>
        )}
      </div>
    </div>
  );
}

// ---------- Additive page decorations ----------

type OverlayPreset = 'page-number' | 'header' | 'footer' | 'watermark';

const OVERLAY_DEFAULTS: Record<OverlayPreset, {
  template: string;
  placement: TextOverlayPlacement;
  fontSize: number;
  opacity: number;
  rotation: number;
}> = {
  'page-number': { template: 'Page {page} of {pages}', placement: 'bottom-center', fontSize: 10, opacity: 78, rotation: 0 },
  header: { template: '{filename}', placement: 'top-center', fontSize: 10, opacity: 75, rotation: 0 },
  footer: { template: '{filename} - {page}/{pages}', placement: 'bottom-left', fontSize: 9, opacity: 70, rotation: 0 },
  watermark: { template: 'DRAFT', placement: 'center', fontSize: 48, opacity: 18, rotation: 45 },
};

const PLACEMENT_LABELS: Array<[TextOverlayPlacement, string]> = [
  ['top-left', 'Top left'],
  ['top-center', 'Top center'],
  ['top-right', 'Top right'],
  ['bottom-left', 'Bottom left'],
  ['bottom-center', 'Bottom center'],
  ['bottom-right', 'Bottom right'],
  ['center', 'Page center'],
];

function hexColor(value: string): [number, number, number] {
  const match = /^#([0-9a-f]{6})$/i.exec(value);
  if (!match) return [0.28, 0.33, 0.41];
  const raw = match[1]!;
  return [0, 2, 4].map((offset) => parseInt(raw.slice(offset, offset + 2), 16) / 255) as [number, number, number];
}

function PageOverlayDialog({ tabId }: { tabId: string }): JSX.Element {
  const tab = useStore((state) => state.tabs.find((candidate) => candidate.id === tabId));
  const [preset, setPresetState] = useState<OverlayPreset>('page-number');
  const [template, setTemplate] = useState(OVERLAY_DEFAULTS['page-number'].template);
  const [placement, setPlacement] = useState<TextOverlayPlacement>(OVERLAY_DEFAULTS['page-number'].placement);
  const [fontSize, setFontSize] = useState(String(OVERLAY_DEFAULTS['page-number'].fontSize));
  const [opacity, setOpacity] = useState(String(OVERLAY_DEFAULTS['page-number'].opacity));
  const [rotation, setRotation] = useState(String(OVERLAY_DEFAULTS['page-number'].rotation));
  const [margin, setMargin] = useState('24');
  const [color, setColor] = useState('#475569');
  const [scope, setScope] = useState<'all' | 'range'>('all');
  const [range, setRange] = useState(tab ? `1-${tab.pageCount}` : '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!tab) return <></>;
  const signatureField = tab.form.fields.find((field) => field.kind === 'signature');
  const disabledReason = !tab.editable
    ? 'This document is view-only, so page content cannot be added.'
    : tab.saving
      ? 'Wait for the current save to finish before adding page content.'
    : tab.mutating
      ? 'Wait for the current document operation to finish before adding page content.'
    : signatureField
      ? `This PDF contains the signature field “${signatureField.name}”. Adding page content would invalidate its signature.`
      : null;

  const selectPreset = (next: OverlayPreset) => {
    const defaults = OVERLAY_DEFAULTS[next];
    setPresetState(next);
    setTemplate(defaults.template);
    setPlacement(defaults.placement);
    setFontSize(String(defaults.fontSize));
    setOpacity(String(defaults.opacity));
    setRotation(String(defaults.rotation));
    setError(null);
  };

  const apply = async () => {
    setError(null);
    if (disabledReason) {
      setError(disabledReason);
      return;
    }
    let pages: number[];
    try {
      pages = scope === 'all'
        ? Array.from({ length: tab.pageCount }, (_, index) => index)
        : parsePageRanges(range, tab.pageCount);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    const size = Number(fontSize);
    const alpha = Number(opacity);
    const angle = Number(rotation);
    const inset = Number(margin);
    if (!Number.isFinite(size) || size < 4 || size > 144) {
      setError('Font size must be between 4 and 144 points.');
      return;
    }
    if (!Number.isFinite(alpha) || alpha < 1 || alpha > 100) {
      setError('Opacity must be between 1 and 100 percent.');
      return;
    }
    if (!Number.isFinite(angle) || angle < -180 || angle > 180) {
      setError('Rotation must be between -180 and 180 degrees.');
      return;
    }
    if (!Number.isFinite(inset) || inset < 0 || inset > 240) {
      setError('Margin must be between 0 and 240 points.');
      return;
    }
    setBusy(true);
    const ok = await applyOps(tabId, [{
      type: 'addTextOverlay',
      spec: {
        pages,
        template,
        filename: baseName(tab.path ?? tab.title),
        placement,
        fontSize: size,
        color: hexColor(color),
        opacity: alpha / 100,
        displayRotation: angle,
        margin: inset,
      },
    }]);
    setBusy(false);
    if (ok) {
      useStore.setState({ modal: null });
      useStore.getState().toast('success', `${preset === 'page-number' ? 'Page numbers' : preset[0]!.toUpperCase() + preset.slice(1)} added. Save the PDF to keep them.`);
    }
  };

  const previewStyle = {
    color,
    opacity: Math.max(0.1, Math.min(1, Number(opacity) / 100 || 1)),
    fontSize: `${Math.max(8, Math.min(22, Number(fontSize) / 2 || 10))}px`,
    transform: `translate(-50%, -50%) rotate(${-Number(rotation || 0)}deg)`,
  };

  return (
    <div className="modal page-overlay-modal">
      <h2>Add page decoration</h2>
      <p className="modal-sub">Adds new PDF page content. It does not edit, reflow, cover securely, or redact existing text. Organize and rotate pages first so numbering stays meaningful; you can undo this document edit before saving.</p>
      <div className="overlay-preset-row" role="group" aria-label="Decoration type">
        {(['page-number', 'header', 'footer', 'watermark'] as OverlayPreset[]).map((item) => (
          <button key={item} className={`text-btn${preset === item ? ' active' : ''}`} onClick={() => selectPreset(item)}>
            {item === 'page-number' ? 'Page numbers' : item[0]!.toUpperCase() + item.slice(1)}
          </button>
        ))}
      </div>
      <div className="page-overlay-layout">
        <div className="page-overlay-fields">
          <label>Text template</label>
          <input value={template} onChange={(event) => setTemplate(event.target.value)} aria-label="Overlay text template" />
          <span className="field-hint">Tokens: {'{page}'} {'{pages}'} {'{filename}'}</span>
          <label>Pages</label>
          <div className="inline-fields">
            <select value={scope} onChange={(event) => setScope(event.target.value as 'all' | 'range')} aria-label="Overlay page scope">
              <option value="all">All pages</option>
              <option value="range">Page range</option>
            </select>
            <input value={range} onChange={(event) => setRange(event.target.value)} disabled={scope === 'all'} placeholder="1-3, 7" aria-label="Overlay page range" />
          </div>
          <label>Placement</label>
          <select value={placement} onChange={(event) => setPlacement(event.target.value as TextOverlayPlacement)} aria-label="Overlay placement">
            {PLACEMENT_LABELS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <div className="overlay-number-grid">
            <label>Size <input type="number" min="4" max="144" value={fontSize} onChange={(event) => setFontSize(event.target.value)} /></label>
            <label>Opacity % <input type="number" min="1" max="100" value={opacity} onChange={(event) => setOpacity(event.target.value)} /></label>
            <label>Rotation deg <input type="number" min="-180" max="180" value={rotation} onChange={(event) => setRotation(event.target.value)} /></label>
            <label>Margin <input type="number" min="0" max="240" value={margin} onChange={(event) => setMargin(event.target.value)} /></label>
          </div>
          <label className="color-field">Color <input type="color" value={color} onChange={(event) => setColor(event.target.value)} /></label>
        </div>
        <div className="page-overlay-preview" aria-label="Approximate decoration preview">
          <span className={`preview-anchor ${placement}`} style={previewStyle}>
            {template.replace(/\{(page|pages|filename)\}/g, (_match, token: string) => {
              if (token === 'page') return '1';
              if (token === 'pages') return String(tab.pageCount);
              return baseName(tab.path ?? tab.title);
            }) || 'Preview'}
          </span>
        </div>
      </div>
      {(error ?? disabledReason) && <p className="form-error">{error ?? disabledReason}</p>}
      <div className="modal-actions">
        <button className="text-btn" onClick={() => useStore.setState({ modal: null })}>Cancel</button>
        <button className="text-btn primary" disabled={busy || template.trim() === '' || disabledReason !== null} onClick={() => void apply()}>
          {busy ? 'Adding…' : `Add ${preset === 'page-number' ? 'page numbers' : preset}`}
        </button>
      </div>
    </div>
  );
}

// ---------- Secure rasterized redaction ----------

function SecureRedactionDialog({ tabId }: { tabId: string }): JSX.Element {
  const tab = useStore((state) => state.tabs.find((candidate) => candidate.id === tabId));
  const [dpi, setDpi] = useState<SecureRedactionDpi>(200);
  const [busy, setBusy] = useState(false);
  const [clearArmed, setClearArmed] = useState(false);

  if (!tab) return <div className="modal narrow"><p>This document is no longer open.</p></div>;
  const count = tab.redactions.length;

  const startMarking = () => useStore.setState({ modal: null, tool: 'redact' });
  const clearMarks = () => {
    if (!clearArmed) {
      setClearArmed(true);
      return;
    }
    useStore.getState().clearRedactions(tabId);
    setClearArmed(false);
  };
  const exportCopy = async () => {
    setBusy(true);
    await exportSecureRedactedCopy(tabId, dpi, undefined, true);
    setBusy(false);
  };

  return (
    <div className="modal security-modal">
      <h2>Secure rasterized redacted copy</h2>
      <p className="modal-sub">
        Creates a separate PDF by rebuilding every page from pixels and permanently burning the marked areas black.
        The source and open tab stay unchanged. Red hatched marks in the viewer are only instructions - content is not
        removed until this verified export succeeds.
      </p>
      <div className="security-mark-count">
        <strong>{count}</strong> area{count === 1 ? '' : 's'} marked
        <button className="text-btn" onClick={startMarking}>{count === 0 ? 'Start marking' : 'Mark more'}</button>
        {count > 0 && (
          <button className={`text-btn${clearArmed ? ' danger' : ''}`} onClick={clearMarks}>
            {clearArmed ? 'Confirm clear all' : 'Clear all marks'}
          </button>
        )}
      </div>
      <label className="security-quality">
        Raster quality
        <select value={dpi} onChange={(event) => setDpi(Number(event.target.value) as SecureRedactionDpi)}>
          <option value={144}>144 DPI - smaller screen copy</option>
          <option value={200}>200 DPI - recommended</option>
          <option value={300}>300 DPI - print quality, large file</option>
        </select>
      </label>
      <div className="security-losses">
        <strong>The new copy permanently loses:</strong>
        <ul>
          <li>selectable/searchable text, vectors, accessibility tags, and reading order</li>
          <li>forms, links, comments, annotation interactivity, bookmarks, and layers</li>
          <li>metadata, attachments, scripts/actions, and digital signatures</li>
        </ul>
        <p>Pending form values and annotations are first rendered into the pixels so the copy matches the visible working document.</p>
      </div>
      {!tab.editable && <p className="form-error">View-only documents cannot be rasterized securely in this version.</p>}
      <div className="modal-actions">
        <button className="text-btn" disabled={busy} onClick={() => useStore.setState({ modal: null })}>Cancel</button>
        <button className="text-btn primary" disabled={busy || count === 0 || !tab.editable} onClick={() => void exportCopy()}>
          {busy ? 'Rasterizing and verifying…' : 'Create verified redacted copy…'}
        </button>
      </div>
    </div>
  );
}

function SecureRedactionReportDialog({
  result,
}: Extract<NonNullable<Modal>, { kind: 'secure-redaction-report' }>): JSX.Element {
  const report = result.report;
  const checks: Array<[string, boolean]> = [
    ['Marked pixels are black in the reopened output', report.verification.redactionPixelsBlack],
    ['No extractable text layer remains', report.verification.zeroExtractableText],
    ['No document metadata remains', report.verification.noDocumentMetadata],
    ['No live annotations or forms remain', report.verification.noAnnotationsOrForms],
    ['No active content or attachments remain', report.verification.noActiveContentOrAttachments],
    ['One fresh PDF revision with no prior history', report.verification.singleRevision],
  ];
  const size = report.outputBytes >= 1024 * 1024
    ? `${(report.outputBytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.ceil(report.outputBytes / 1024)} KB`;
  return (
    <div className="modal security-modal">
      <h2>Verified secure redacted copy</h2>
      <p className="modal-sub" title={result.path}>{baseName(result.path)} - {report.pageCount} pages, {report.redactionCount} areas, {report.dpi} DPI, {size}</p>
      <div className="security-checks">
        {checks.map(([label, passed]) => (
          <div key={label} className={passed ? 'passed' : 'failed'}>
            <span>{passed ? '✓' : '!'}</span>{label}
          </div>
        ))}
      </div>
      <div className="security-losses">
        <strong>Permanent output changes:</strong>
        <ul>{report.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
        <p>The source tab and its red hatched marks remain unchanged. Clear the marks explicitly when you no longer need them.</p>
      </div>
      <div className="modal-actions">
        <button className="text-btn" onClick={() => void window.folio.showInFolder(result.path)}>Show in folder</button>
        <button className="text-btn" onClick={() => { useStore.setState({ modal: null }); void openPath(result.path); }}>Open copy</button>
        <button className="text-btn primary" onClick={() => useStore.setState({ modal: null })}>Done</button>
      </div>
    </div>
  );
}

// ---------- Password ----------

function PasswordDialog({ retry, resolve }: { retry: boolean; resolve: (pwd: string | null) => void }): JSX.Element {
  const [pwd, setPwd] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);

  const submit = (value: string | null) => {
    useStore.setState({ modal: null });
    resolve(value);
  };

  return (
    <div className="modal narrow">
      <h2>Password required</h2>
      <p className="modal-sub">
        {retry ? 'That password was incorrect. Try again.' : 'This document is encrypted. Enter its password to view it.'}
      </p>
      <input
        ref={inputRef}
        type="password"
        value={pwd}
        onChange={(e) => setPwd(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && pwd) submit(pwd);
          if (e.key === 'Escape') submit(null);
        }}
      />
      <div className="modal-actions">
        <button className="text-btn" onClick={() => submit(null)}>Cancel</button>
        <button className="text-btn primary" disabled={!pwd} onClick={() => submit(pwd)}>Unlock</button>
      </div>
    </div>
  );
}

// ---------- Confirm ----------

function ConfirmDialog({
  title,
  detail,
  buttons,
  resolve,
}: Extract<NonNullable<Modal>, { kind: 'confirm' }>): JSX.Element {
  const choose = (id: string) => {
    useStore.setState({ modal: null });
    resolve(id);
  };
  return (
    <div className="modal narrow">
      <h2>{title}</h2>
      {detail && <p className="modal-sub">{detail}</p>}
      <div className="modal-actions">
        {buttons.map((b) => (
          <button
            key={b.id}
            className={`text-btn${b.primary ? ' primary' : ''}${b.danger ? ' danger' : ''}`}
            onClick={() => choose(b.id)}
          >
            {b.label}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------- Sticky note ----------

function NoteDialog({ tabId, annotId }: { tabId: string; annotId: string }): JSX.Element {
  const annot = useStore((s) => s.tabs.find((t) => t.id === tabId)?.annots.find((a) => a.id === annotId));
  const blocked = useStore((s) => {
    const tab = s.tabs.find((t) => t.id === tabId);
    return Boolean(tab?.saving || tab?.mutating);
  });
  const [text, setText] = useState(annot?.contents ?? '');
  const areaRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => areaRef.current?.focus(), []);
  const st = useStore.getState();

  if (!annot) return <></>;

  const save = () => {
    if (blocked) return;
    st.updateAnnot(tabId, annotId, { contents: text });
    useStore.setState({ modal: null });
  };
  const remove = () => {
    if (blocked) return;
    st.removeAnnot(tabId, annotId);
    useStore.setState({ modal: null });
  };

  return (
    <div className="modal narrow">
      <h2>Sticky note · page {annot.pageIndex + 1}</h2>
      <textarea
        ref={areaRef}
        rows={5}
        value={text}
        disabled={blocked}
        placeholder="Note text…"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save();
        }}
      />
      <div className="modal-actions">
        <button className="text-btn danger" disabled={blocked} onClick={remove}>Delete note</button>
        <span className="tb-flex" />
        <button className="text-btn" onClick={() => useStore.setState({ modal: null })}>Cancel</button>
        <button className="text-btn primary" disabled={blocked} onClick={save}>Save note</button>
      </div>
    </div>
  );
}

// ---------- Crash recovery ----------

function RecoveryDialog({ entries }: Extract<NonNullable<Modal>, { kind: 'recovery' }>): JSX.Element {
  const [remaining, setRemaining] = useState(entries);
  const discard = async (id: string) => {
    await window.folio.discardRecovery(id);
    setRemaining((items) => items.filter((item) => item.sessionId !== id));
  };
  return (
    <div className="modal recovery-modal">
      <h2>Recover unsaved work</h2>
      <p className="modal-sub">Folio found changes journaled before the previous session ended. Source files were not modified.</p>
      <div className="recovery-list">
        {remaining.map((entry) => (
          <div className="recovery-item" key={entry.sessionId}>
            <div>
              <strong>{baseName(entry.sourcePath)}</strong>
              <span>{entry.cursor} document edit(s) · {entry.annotations.length} annotation(s)</span>
            </div>
            <button className="text-btn" onClick={() => void discard(entry.sessionId)}>Discard</button>
            <button className="text-btn primary" onClick={() => void recoverEntry(entry)}>Recover</button>
          </div>
        ))}
        {remaining.length === 0 && <div className="panel-empty">No recovery entries remain.</div>}
      </div>
      <div className="modal-actions">
        <button className="text-btn" onClick={() => useStore.setState({ modal: null })}>Close</button>
      </div>
    </div>
  );
}

// ---------- OCR correction ----------

function OcrCorrectionDialog({ jobId }: Extract<NonNullable<Modal>, { kind: 'ocr-correction' }>): JSX.Element {
  const job = useStore((state) => state.jobs.find((item) => item.id === jobId));
  const pages = job?.report?.ocrReview?.pages ?? [];
  const tokens = pages.flatMap((page) => page.tokens.map((token) => ({ ...token, pageIndex: page.pageIndex })));
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(tokens.map((token) => [token.id, token.text])));
  const [threshold, setThreshold] = useState(80);
  const [showAll, setShowAll] = useState(() => !tokens.some((token) => token.confidence < 80));
  const [pageFilter, setPageFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [selectedTokenId, setSelectedTokenId] = useState<string | null>(() =>
    tokens.find((token) => token.confidence < 80)?.id ?? tokens[0]?.id ?? null,
  );
  const [crop, setCrop] = useState<
    | { status: 'idle' | 'loading' }
    | { status: 'ready'; url: string; width: number; height: number }
    | { status: 'error'; message: string }
  >({ status: 'idle' });
  const state = useStore.getState();
  const selectedToken = tokens.find((token) => token.id === selectedTokenId) ?? null;

  useEffect(() => {
    if (!selectedTokenId) {
      setCrop({ status: 'idle' });
      return;
    }
    let canceled = false;
    let objectUrl: string | null = null;
    setCrop({ status: 'loading' });
    void window.folio.getOcrTokenCrop(jobId, selectedTokenId).then((result) => {
      if (canceled) return;
      if (!result.ok) {
        setCrop({ status: 'error', message: result.error.message });
        return;
      }
      const bytes = new Uint8Array(result.value.png);
      const owned = new Uint8Array(bytes.byteLength);
      owned.set(bytes);
      objectUrl = URL.createObjectURL(new Blob([owned.buffer], { type: 'image/png' }));
      setCrop({ status: 'ready', url: objectUrl, width: result.value.width, height: result.value.height });
      window.folio.smokeEvent('ocr-crop-ready');
    });
    return () => {
      canceled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [jobId, selectedTokenId]);

  if (!job || !job.report?.ocrReview || job.spec.kind !== 'ocr') {
    return (
      <div className="modal narrow">
        <h2>OCR correction unavailable</h2>
        <p className="modal-sub">The review token data for this job is no longer available.</p>
        <div className="modal-actions"><button className="text-btn" onClick={() => useStore.setState({ modal: null })}>Close</button></div>
      </div>
    );
  }

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visible = tokens.filter((token) => {
    if (pageFilter !== 'all' && token.pageIndex !== Number(pageFilter)) return false;
    if (!showAll && token.confidence >= threshold) return false;
    if (normalizedQuery && !`${token.text} ${token.context}`.toLocaleLowerCase().includes(normalizedQuery)) return false;
    return true;
  });
  const modified = tokens.filter((token) => (values[token.id] ?? token.text) !== token.text);
  const displayed = visible.slice(0, 500);

  const save = async () => {
    if (modified.length === 0 || job.spec.kind !== 'ocr') return;
    const outputName = baseName(job.spec.outputPath).replace(/\.pdf$/i, ' corrected.pdf');
    const picked = await window.folio.saveFileDialog(outputName, [{ name: 'PDF documents', extensions: ['pdf'] }]);
    if (!picked.ok || !picked.value) return;
    const patches: OcrCorrectionPatch[] = modified.map((token) => ({ tokenId: token.id, text: values[token.id] ?? '' }));
    setBusy(true);
    const result = await window.folio.applyOcrCorrections(job.id, patches, picked.value);
    setBusy(false);
    if (!result.ok) {
      state.toast('error', `OCR correction failed: ${result.error.message}`);
      return;
    }
    useStore.setState({ modal: null });
    state.toast('success', `Saved ${result.value.changedTokens} OCR correction(s)`, {
      label: 'Show in folder',
      run: () => void window.folio.showInFolder(result.value.path),
    });
  };

  return (
    <div className="modal ocr-correction-modal">
      <h2>Review OCR text</h2>
      <p className="modal-sub">
        Edit uncertain words, or clear a word to remove it from the searchable layer. Saving creates a new PDF from the untouched source.
      </p>
      <div className="ocr-review-toolbar">
        <label>
          Page
          <select value={pageFilter} onChange={(event) => setPageFilter(event.target.value)}>
            <option value="all">All reviewed pages</option>
            {pages.map((page) => <option key={page.pageIndex} value={page.pageIndex}>Page {page.pageIndex + 1}</option>)}
          </select>
        </label>
        <label>
          Confidence
          <select value={threshold} disabled={showAll} onChange={(event) => setThreshold(Number(event.target.value))}>
            <option value={60}>Below 60</option>
            <option value={70}>Below 70</option>
            <option value={80}>Below 80</option>
            <option value={90}>Below 90</option>
          </select>
        </label>
        <label className="ocr-show-all">
          <input type="checkbox" checked={showAll} onChange={(event) => setShowAll(event.target.checked)} /> Show all words
        </label>
        <input aria-label="Search OCR tokens" placeholder="Search word or line…" value={query} onChange={(event) => setQuery(event.target.value)} />
      </div>
      <div className="ocr-review-summary">
        {visible.length} matching token(s) · {modified.length} edited
        {visible.length > displayed.length && ` · showing first ${displayed.length}`}
      </div>
      <div className="ocr-review-body">
        <aside className="ocr-crop-panel" aria-live="polite">
          <div className="ocr-crop-frame">
            {crop.status === 'ready' && selectedToken ? (
              <img
                src={crop.url}
                width={crop.width}
                height={crop.height}
                alt={`Source scan around ${selectedToken.text}`}
              />
            ) : crop.status === 'error' ? (
              <span>{crop.message}</span>
            ) : crop.status === 'loading' ? (
              <span>Rendering source crop…</span>
            ) : (
              <span>Select a token to inspect its scan.</span>
            )}
          </div>
          {selectedToken && (
            <div className="ocr-crop-caption">
              <strong>{selectedToken.text}</strong>
              <span>Page {selectedToken.pageIndex + 1} · {Math.round(selectedToken.confidence)}% confidence</span>
              <span>{selectedToken.context}</span>
            </div>
          )}
        </aside>
        <div className="ocr-token-list">
          {displayed.map((token) => {
            const value = values[token.id] ?? token.text;
            const changed = value !== token.text;
            const selected = token.id === selectedTokenId;
            return (
              <div
                className={`ocr-token-row${changed ? ' changed' : ''}${selected ? ' selected' : ''}`}
                key={token.id}
                onMouseDown={() => setSelectedTokenId(token.id)}
              >
                <span className="ocr-token-page">p. {token.pageIndex + 1}</span>
                <span className={`ocr-confidence${token.confidence < 60 ? ' low' : ''}`}>{Math.round(token.confidence)}%</span>
                <input
                  value={value}
                  aria-label={`OCR token ${token.text}`}
                  onFocus={() => setSelectedTokenId(token.id)}
                  onChange={(event) => setValues((current) => ({ ...current, [token.id]: event.target.value }))}
                />
                <button
                  className="text-btn"
                  disabled={!changed}
                  onClick={() => setValues((current) => ({ ...current, [token.id]: token.text }))}
                >
                  Reset
                </button>
                <span className="ocr-token-context" title={token.context}>{token.context}</span>
              </div>
            );
          })}
          {displayed.length === 0 && <div className="panel-empty">No tokens match these filters.</div>}
        </div>
      </div>
      <div className="modal-actions">
        <button className="text-btn" onClick={() => useStore.setState({ modal: null })}>Cancel</button>
        <button className="text-btn primary" disabled={modified.length === 0 || busy} onClick={() => void save()}>
          {busy ? 'Writing corrected PDF…' : `Save corrected copy${modified.length ? ` (${modified.length})` : ''}…`}
        </button>
      </div>
    </div>
  );
}

// ---------- Host ----------

export function ModalHost(): JSX.Element | null {
  const modal = useStore((s) => s.modal);
  if (!modal) return null;
  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        // Confirm/password resolve their promises; don't allow click-away for those.
        if (modal.kind === 'confirm' || modal.kind === 'password' || modal.kind === 'secure-redaction') return;
        if (e.target === e.currentTarget) useStore.setState({ modal: null });
      }}
    >
      {modal.kind === 'merge' && <MergeDialog initialPaths={modal.initialPaths} />}
      {modal.kind === 'split' && <SplitDialog path={modal.path} />}
      {modal.kind === 'metadata' && <MetadataDialog tabId={modal.tabId} />}
      {modal.kind === 'page-overlay' && <PageOverlayDialog tabId={modal.tabId} />}
      {modal.kind === 'secure-redaction' && <SecureRedactionDialog tabId={modal.tabId} />}
      {modal.kind === 'secure-redaction-report' && <SecureRedactionReportDialog {...modal} />}
      {modal.kind === 'password' && <PasswordDialog retry={modal.retry} resolve={modal.resolve} />}
      {modal.kind === 'confirm' && <ConfirmDialog {...modal} />}
      {modal.kind === 'note' && <NoteDialog tabId={modal.tabId} annotId={modal.annotId} />}
      {modal.kind === 'recovery' && <RecoveryDialog {...modal} />}
      {modal.kind === 'ocr-correction' && <OcrCorrectionDialog {...modal} />}
    </div>
  );
}
