import { useMemo, useState } from 'react';
import type { JobRecord, JobSpec } from '../../shared/models';
import { parsePageRanges } from '../../shared/pageRanges';
import { cancelJob, enqueueJobs, retryJob } from '../actions';
import { activeTab, useStore } from '../store';
import { Icon } from './Icon';

type NewKind = JobSpec['kind'];

const PDF_FILTER = [{ name: 'PDF documents', extensions: ['pdf'] }];
const IMAGE_FILTER = [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'tif', 'tiff', 'webp'] }];
const OFFICE_FILTER = [{
  name: 'Office documents',
  extensions: ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf'],
}];

function basename(filePath: string): string {
  return filePath.split(/[\\/]/).pop() ?? filePath;
}

function stem(filePath: string): string {
  return basename(filePath).replace(/\.[^.]+$/, '');
}

function joinPath(directory: string, name: string): string {
  const separator = window.folio.platform === 'win32' ? '\\' : '/';
  return `${directory.replace(/[\\/]$/, '')}${separator}${name}`;
}

function kindLabel(kind: JobRecord['spec']['kind']): string {
  return ({
    ocr: 'OCR searchable PDF',
    'pdf-to-text': 'PDF → Text',
    'pdf-to-markdown': 'PDF → Markdown',
    'pdf-to-html': 'PDF → HTML',
    'pdf-to-images': 'PDF → Images',
    'images-to-pdf': 'Images → PDF',
    'office-to-pdf': 'Office → PDF',
  } as const)[kind];
}

function stateLabel(job: JobRecord): string {
  if (job.state === 'running') return job.progress.message ?? job.progress.phase;
  if (job.state === 'interrupted') return 'Interrupted — retry available';
  return job.state;
}

function JobCard({ job }: { job: JobRecord }): JSX.Element {
  const percent = job.progress.total > 0
    ? Math.max(0, Math.min(100, Math.round((job.progress.completed / job.progress.total) * 100)))
    : 0;
  return (
    <article className={`job-card state-${job.state}`}>
      <div className="job-card-head">
        <div>
          <strong>{kindLabel(job.spec.kind)}</strong>
          <span className="job-source">
            {basename('inputPath' in job.spec ? job.spec.inputPath : job.spec.inputPaths[0] ?? 'Images')}
          </span>
        </div>
        <span className={`job-state ${job.state}`}>{stateLabel(job)}</span>
      </div>
      {(job.state === 'running' || job.state === 'queued') && (
        <div className="job-progress"><span style={{ width: `${job.state === 'queued' ? 0 : percent}%` }} /></div>
      )}
      {job.error && <p className="job-error">{job.error.message}</p>}
      {job.report && (
        <details className="job-report">
          <summary>Conversion report</summary>
          {job.report.engine && <p>Engine: {job.report.engine.name} {job.report.engine.version ?? ''}</p>}
          {job.report.pages && (
            <>
              <p>
                Pages: {job.report.pages.filter((page) => page.status === 'processed').length} processed,{' '}
                {job.report.pages.filter((page) => page.status === 'skipped').length} skipped
              </p>
              {job.report.pages.some((page) => page.orientationDegrees !== undefined) && (
                <p>Orientation analysis recorded for {job.report.pages.filter((page) => page.orientationDegrees !== undefined).length} page(s).</p>
              )}
              {job.report.pages.some((page) => Math.abs(page.deskewDegrees ?? 0) >= 0.3) && (
                <p>Deskew applied to {job.report.pages.filter((page) => Math.abs(page.deskewDegrees ?? 0) >= 0.3).length} page(s).</p>
              )}
              {job.report.pages.some((page) => (page.orientationDegrees ?? 0) !== 0 || Math.abs(page.deskewDegrees ?? 0) >= 0.3) && (
                <ul>
                  {job.report.pages
                    .filter((page) => (page.orientationDegrees ?? 0) !== 0 || Math.abs(page.deskewDegrees ?? 0) >= 0.3)
                    .map((page) => (
                      <li key={page.page}>
                        Page {page.page}:
                        {(page.orientationDegrees ?? 0) !== 0 && ` orientation ${page.orientationDegrees}°${page.orientationConfidence === undefined ? '' : ` (${page.orientationConfidence.toFixed(1)} confidence)`}`}
                        {(page.orientationDegrees ?? 0) !== 0 && Math.abs(page.deskewDegrees ?? 0) >= 0.3 && ';'}
                        {Math.abs(page.deskewDegrees ?? 0) >= 0.3 && ` deskew ${page.deskewDegrees?.toFixed(2)}°`}
                      </li>
                    ))}
                </ul>
              )}
            </>
          )}
          {job.report.warnings.length > 0 && (
            <ul>{job.report.warnings.slice(0, 8).map((warning, index) => <li key={index}>{warning}</li>)}</ul>
          )}
        </details>
      )}
      <div className="job-actions">
        {(job.state === 'queued' || job.state === 'running') && (
          <button className="text-btn" onClick={() => void cancelJob(job.id)}>Cancel</button>
        )}
        {['failed', 'canceled', 'interrupted'].includes(job.state) && (
          <button className="text-btn" onClick={() => void retryJob(job.id)}>Retry</button>
        )}
        {job.outputs[0] && (
          <button className="text-btn" onClick={() => void window.folio.showInFolder(job.outputs[0]!)}>Show output</button>
        )}
        {job.state === 'succeeded' && job.report?.ocrReview && (
          <button
            className="text-btn primary"
            onClick={() => useStore.setState({ modal: { kind: 'ocr-correction', jobId: job.id } })}
          >
            Review OCR
          </button>
        )}
      </div>
    </article>
  );
}

export function ConversionCenter(): JSX.Element {
  const jobs = useStore((state) => state.jobs);
  const capabilities = useStore((state) => state.jobCapabilities);
  const current = useStore(activeTab);
  const [kind, setKind] = useState<NewKind>('ocr');
  const [dpi, setDpi] = useState(300);
  const [language, setLanguage] = useState('eng');
  const [pageMode, setPageMode] = useState<'all' | 'current' | 'range'>('all');
  const [pageRange, setPageRange] = useState('1-3');
  const [skipTextPages, setSkipTextPages] = useState(true);
  const [autoOrient, setAutoOrient] = useState(true);
  const [deskew, setDeskew] = useState(true);
  const [imageFormat, setImageFormat] = useState<'png' | 'jpeg'>('png');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const availableLanguages = (capabilities?.tesseract.languages ?? []).filter((item) => item !== 'osd' && item !== 'equ');
  const sortedJobs = useMemo(() => [...jobs].sort((a, b) => b.createdAt - a.createdAt), [jobs]);

  const choosePdf = async (): Promise<string | null> => {
    if (current?.path?.toLowerCase().endsWith('.pdf')) return current.path;
    const picked = await window.folio.openFilesDialog(PDF_FILTER);
    return picked.ok ? picked.value[0] ?? null : null;
  };

  const queue = async () => {
    setFormError(null);
    setBusy(true);
    try {
      if (kind === 'images-to-pdf') {
        const picked = await window.folio.openFilesDialog(IMAGE_FILTER);
        if (!picked.ok || picked.value.length === 0) return;
        const target = await window.folio.saveFileDialog(`${stem(picked.value[0]!)}.pdf`, PDF_FILTER);
        if (!target.ok || !target.value) return;
        await enqueueJobs([{ kind, inputPaths: picked.value, outputPath: target.value }]);
        return;
      }
      if (kind === 'office-to-pdf') {
        const picked = await window.folio.openFilesDialog(OFFICE_FILTER);
        if (!picked.ok || picked.value.length === 0) return;
        const directory = await window.folio.chooseDirDialog();
        if (!directory.ok || !directory.value) return;
        await enqueueJobs(picked.value.map((inputPath) => ({
          kind,
          inputPath,
          outputPath: joinPath(directory.value!, `${stem(inputPath)}.pdf`),
        })));
        return;
      }

      const inputPath = await choosePdf();
      if (!inputPath) return;
      if (kind === 'pdf-to-images') {
        const directory = await window.folio.chooseDirDialog();
        if (!directory.ok || !directory.value) return;
        await enqueueJobs([{ kind, inputPath, outputDir: directory.value, format: imageFormat, dpi }]);
        return;
      }

      let pages: number[] | undefined;
      if (kind === 'ocr' && pageMode !== 'all') {
        if (!current?.path || current.path !== inputPath) {
          setFormError('Open the source PDF in Folio before choosing a current page or page range.');
          return;
        }
        if (pageMode === 'current') pages = [current.currentPage];
        else {
          try {
            pages = parsePageRanges(pageRange, current.pageCount);
          } catch (error) {
            setFormError(error instanceof Error ? error.message : String(error));
            return;
          }
        }
      }
      const config: { suffix: string; filter: { name: string; extensions: string[] }[] } = ({
        ocr: { suffix: ' searchable.pdf', filter: PDF_FILTER },
        'pdf-to-text': { suffix: '.txt', filter: [{ name: 'Plain text', extensions: ['txt'] }] },
        'pdf-to-markdown': { suffix: '.md', filter: [{ name: 'Markdown', extensions: ['md'] }] },
        'pdf-to-html': { suffix: '.html', filter: [{ name: 'HTML', extensions: ['html'] }] },
      })[kind];
      const target = await window.folio.saveFileDialog(`${stem(inputPath)}${config.suffix}`, config.filter);
      if (!target.ok || !target.value) return;
      const spec: JobSpec = kind === 'ocr'
        ? {
            kind,
            inputPath,
            outputPath: target.value,
            language,
            dpi,
            pages,
            skipTextPages,
            autoOrient,
            deskew,
          }
        : { kind, inputPath, outputPath: target.value };
      await enqueueJobs([spec]);
    } finally {
      setBusy(false);
    }
  };

  const unavailable = kind === 'ocr' && capabilities && !capabilities.tesseract.available
    ? capabilities.tesseract.reason
    : kind === 'office-to-pdf' && capabilities && !capabilities.libreOffice.available
      ? capabilities.libreOffice.reason
      : null;

  return (
    <div className="conversion-center">
      <header className="conversion-header">
        <div>
          <h1>Conversion Center</h1>
          <p>Local background jobs. Originals stay untouched; outputs are committed only after completion.</p>
        </div>
        <button className="icon-btn" title="Close" onClick={() => useStore.setState({ conversionOpen: false })}>
          <Icon name="close" />
        </button>
      </header>
      <div className="conversion-layout">
        <section className="conversion-new">
          <h2>New job</h2>
          <label>Operation</label>
          <select value={kind} onChange={(event) => setKind(event.target.value as NewKind)}>
            <option value="ocr">OCR searchable PDF</option>
            <option value="pdf-to-text">PDF → Text</option>
            <option value="pdf-to-markdown">PDF → Markdown</option>
            <option value="pdf-to-html">PDF → HTML</option>
            <option value="pdf-to-images">PDF → Images</option>
            <option value="images-to-pdf">Images → PDF</option>
            <option value="office-to-pdf">Office → PDF (LibreOffice)</option>
          </select>
          {(kind === 'ocr' || kind === 'pdf-to-images') && (
            <>
              <label>Resolution</label>
              <select value={dpi} onChange={(event) => setDpi(Number(event.target.value))}>
                <option value={150}>150 DPI</option>
                <option value={300}>300 DPI</option>
                <option value={400}>400 DPI</option>
              </select>
            </>
          )}
          {kind === 'ocr' && (
            <>
              <label>OCR language</label>
              <select value={language} onChange={(event) => setLanguage(event.target.value)}>
                {(availableLanguages.length > 0 ? availableLanguages : ['eng']).map((item) => (
                  <option key={item} value={item}>{item}</option>
                ))}
              </select>
              <label>Pages</label>
              <select value={pageMode} onChange={(event) => setPageMode(event.target.value as typeof pageMode)}>
                <option value="all">All pages</option>
                <option value="current" disabled={!current?.path}>Current page{current ? ` (${current.currentPage + 1})` : ''}</option>
                <option value="range" disabled={!current?.path}>Page range</option>
              </select>
              {pageMode === 'range' && (
                <input
                  aria-label="OCR page range"
                  value={pageRange}
                  onChange={(event) => setPageRange(event.target.value)}
                  placeholder="1-3, 6, 9-10"
                />
              )}
              <label>Existing text</label>
              <select value={skipTextPages ? 'skip' : 'force'} onChange={(event) => setSkipTextPages(event.target.value === 'skip')}>
                <option value="skip">Skip pages with usable text</option>
                <option value="force">Force OCR on selected pages</option>
              </select>
              <label className="conversion-check">
                <input type="checkbox" checked={autoOrient} onChange={(event) => setAutoOrient(event.target.checked)} />
                Detect scan orientation
              </label>
              <label className="conversion-check">
                <input type="checkbox" checked={deskew} onChange={(event) => setDeskew(event.target.checked)} />
                Straighten skewed text lines
              </label>
              <p className="conversion-note">
                {capabilities?.tesseract.path ? 'Using native Tesseract.' : 'Using Folio’s bundled English OCR engine.'}
                {' '}The source PDF is never modified.
              </p>
            </>
          )}
          {kind === 'pdf-to-images' && (
            <>
              <label>Image format</label>
              <select value={imageFormat} onChange={(event) => setImageFormat(event.target.value as 'png' | 'jpeg')}>
                <option value="png">PNG</option>
                <option value="jpeg">JPEG</option>
              </select>
            </>
          )}
          {current?.path && kind !== 'images-to-pdf' && kind !== 'office-to-pdf' && (
            <p className="conversion-source">Source: {current.title}</p>
          )}
          {unavailable && <p className="dependency-warning">{unavailable}</p>}
          {formError && <p className="dependency-warning">{formError}</p>}
          <button className="text-btn primary conversion-run" disabled={busy || Boolean(unavailable)} onClick={() => void queue()}>
            {busy ? 'Choosing files…' : 'Choose output & queue'}
          </button>
        </section>
        <section className="conversion-history">
          <h2>Jobs</h2>
          {sortedJobs.length === 0 ? (
            <div className="panel-empty">No conversion jobs yet.</div>
          ) : sortedJobs.map((job) => <JobCard key={job.id} job={job} />)}
        </section>
      </div>
    </div>
  );
}
