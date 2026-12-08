// Renders one PDF page: canvas raster, selectable text layer, annotation
// overlays, and search-highlight overlays. Mounted only while (nearly)
// visible; the parent shell reserves layout space.
import { useEffect, useRef, useState } from 'react';
import type { PageViewport } from 'pdfjs-dist';
import * as pdf from '../pdfService';
import { pageViewports, type PageText } from '../pdfService';
import { rectsForRange, type CssRect } from '../searchGeom';
import { useStore, type LocalAnnot, type SearchResult } from '../store';
import { FormLayer } from './FormLayer';

interface Props {
  tabId: string;
  pageIndex: number;
  scale: number;
  viewRotation: number;
  docVersion: number;
  editable: boolean;
}

let smokeAnnounced = false;

const rgb = (c: [number, number, number], a = 1) =>
  `rgba(${c.map((v) => Math.round(v * 255)).join(',')},${a})`;

export function PageView({ tabId, pageIndex, scale, viewRotation, docVersion, editable }: Props): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<PageViewport | null>(null);
  const [pageText, setPageText] = useState<PageText | null>(null);
  const [redactionDrag, setRedactionDrag] = useState<{ startX: number; startY: number; x: number; y: number } | null>(null);

  const tool = useStore((s) => s.tool);
  const annots = useStore(
    (s) => s.tabs.find((t) => t.id === tabId)?.annots,
  )?.filter((a) => a.pageIndex === pageIndex);
  const redactions = useStore(
    (s) => s.tabs.find((t) => t.id === tabId)?.redactions,
  )?.filter((mark) => mark.pageIndex === pageIndex);
  const search = useStore((s) => s.tabs.find((t) => t.id === tabId)?.search);
  const results = (search?.results ?? []).filter((r) => r.page === pageIndex);
  const currentResult: SearchResult | null =
    search && search.current >= 0 ? (search.results[search.current] ?? null) : null;

  // Main render effect
  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;
    (async () => {
      const page = await pdf.getPage(tabId, pageIndex);
      if (cancelled || !canvasRef.current || !textRef.current || !rootRef.current) return;
      const rotation = (page.rotate + viewRotation) % 360;
      const vp = page.getViewport({ scale, rotation });

      const canvas = canvasRef.current;
      const output = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(vp.width * output);
      canvas.height = Math.floor(vp.height * output);
      canvas.style.width = `${Math.floor(vp.width)}px`;
      canvas.style.height = `${Math.floor(vp.height)}px`;
      const root = rootRef.current;
      root.style.width = `${Math.floor(vp.width)}px`;
      root.style.height = `${Math.floor(vp.height)}px`;
      root.style.setProperty('--scale-factor', String(vp.scale));
      root.style.setProperty('--total-scale-factor', String(vp.scale));

      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) return;
      renderTask = page.render({
        canvasContext: ctx,
        viewport: vp,
        transform: output !== 1 ? [output, 0, 0, output, 0, 0] : undefined,
      });
      await renderTask.promise;
      if (cancelled) return;

      const textDiv = textRef.current;
      textDiv.textContent = '';
      const textLayer = new pdf.pdfjs.TextLayer({
        textContentSource: page.streamTextContent(),
        container: textDiv,
        viewport: vp,
      });
      await textLayer.render();
      if (cancelled) return;

      pageViewports.set(`${tabId}:${pageIndex}`, vp);
      setViewport(vp);
      if (!smokeAnnounced) {
        smokeAnnounced = true;
        window.folio.smokeEvent('page-rendered');
      }
    })().catch((err: unknown) => {
      if (err instanceof Error && err.name === 'RenderingCancelledException') return;
      window.folio.log('error', 'page.render', { pageIndex, message: String(err) });
    });
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [tabId, pageIndex, scale, viewRotation, docVersion]);

  // Text cache for search-highlight geometry
  useEffect(() => {
    if (results.length > 0 && !pageText) {
      void pdf.getPageText(tabId, pageIndex).then(setPageText).catch(() => undefined);
    }
  }, [results.length, pageText, tabId, pageIndex, docVersion]);

  // Scroll the current match into view
  const currentRef = useRef<HTMLDivElement>(null);
  const currentKey = currentResult ? `${currentResult.page}:${currentResult.start}` : '';
  useEffect(() => {
    const el = currentRef.current;
    if (currentResult?.page !== pageIndex || !el) return;
    // Scroll only the viewer container — never ancestors/app chrome.
    const container = el.closest('.docview');
    if (!(container instanceof HTMLElement)) return;
    const rect = el.getBoundingClientRect();
    const cRect = container.getBoundingClientRect();
    if (rect.top >= cRect.top + 60 && rect.bottom <= cRect.bottom - 60) return; // already comfortably visible
    const top = rect.top - cRect.top + container.scrollTop - container.clientHeight / 2;
    container.scrollTo({ top, behavior: 'smooth' });
  }, [currentKey, viewport]);

  const onPageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (tool !== 'note' || !editable) return;
    const st = useStore.getState();
    const vp = pageViewports.get(`${tabId}:${pageIndex}`);
    const canvas = canvasRef.current;
    if (!vp || !canvas) return;
    const cr = canvas.getBoundingClientRect();
    const [x, y] = vp.convertToPdfPoint(e.clientX - cr.left, e.clientY - cr.top) as [number, number];
    const annot: LocalAnnot = {
      id: crypto.randomUUID(),
      kind: 'note',
      pageIndex,
      rects: [{ x, y: y - 22, w: 0, h: 0 }],
      color: st.annotColor,
      opacity: 1,
      contents: '',
      author: st.settings.authorName,
      createdAt: Date.now(),
    };
    st.addAnnot(tabId, annot);
    useStore.setState({ tool: 'select', modal: { kind: 'note', tabId, annotId: annot.id } });
  };

  const pagePointer = (e: React.PointerEvent<HTMLDivElement>): { x: number; y: number } | null => {
    const root = rootRef.current;
    if (!root || !viewport) return null;
    const bounds = root.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(viewport.width, e.clientX - bounds.left)),
      y: Math.max(0, Math.min(viewport.height, e.clientY - bounds.top)),
    };
  };

  const onRedactionPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (tool !== 'redact' || !editable || e.button !== 0) return;
    const point = pagePointer(e);
    if (!point) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setRedactionDrag({ startX: point.x, startY: point.y, x: point.x, y: point.y });
  };

  const onRedactionPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!redactionDrag || tool !== 'redact') return;
    const point = pagePointer(e);
    if (!point) return;
    e.preventDefault();
    setRedactionDrag((current) => current ? { ...current, x: point.x, y: point.y } : null);
  };

  const finishRedactionDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!redactionDrag || tool !== 'redact' || !viewport) return;
    const point = pagePointer(e) ?? { x: redactionDrag.x, y: redactionDrag.y };
    const width = Math.abs(point.x - redactionDrag.startX);
    const height = Math.abs(point.y - redactionDrag.startY);
    setRedactionDrag(null);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (width < 4 || height < 4) return;
    const [x1, y1] = viewport.convertToPdfPoint(redactionDrag.startX, redactionDrag.startY) as [number, number];
    const [x2, y2] = viewport.convertToPdfPoint(point.x, point.y) as [number, number];
    useStore.getState().addRedaction(tabId, {
      id: crypto.randomUUID(),
      pageIndex,
      rect: { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) },
    });
  };

  const annotRects = (a: LocalAnnot): CssRect[] => {
    if (!viewport) return [];
    return a.rects.map((r) => {
      const [x1, y1, x2, y2] = viewport.convertToViewportRectangle([r.x, r.y, r.x + r.w, r.y + r.h]) as [
        number, number, number, number,
      ];
      return {
        left: Math.min(x1, x2),
        top: Math.min(y1, y2),
        width: Math.abs(x2 - x1),
        height: Math.abs(y2 - y1),
      };
    });
  };

  return (
    <div
      ref={rootRef}
      className={`page tool-${tool}`}
      onClick={onPageClick}
      onPointerDown={onRedactionPointerDown}
      onPointerMove={onRedactionPointerMove}
      onPointerUp={finishRedactionDrag}
      onPointerCancel={() => setRedactionDrag(null)}
    >
      <canvas ref={canvasRef} />

      <div className="annot-overlay">
        {viewport &&
          annots?.map((a) =>
            a.kind === 'note' ? (
              <button
                key={a.id}
                className="note-pin"
                style={{
                  left: viewport.convertToViewportPoint(a.rects[0]!.x, a.rects[0]!.y + 22)[0],
                  top: viewport.convertToViewportPoint(a.rects[0]!.x, a.rects[0]!.y + 22)[1],
                  background: rgb(a.color),
                }}
                title={a.contents || 'Note'}
                onClick={(e) => {
                  e.stopPropagation();
                  useStore.setState({ modal: { kind: 'note', tabId, annotId: a.id } });
                }}
              >
                ✎
              </button>
            ) : (
              annotRects(a).map((r, i) => (
                <div
                  key={`${a.id}-${i}`}
                  className={`annot annot-${a.kind}`}
                  style={{
                    left: r.left,
                    top: r.top,
                    width: r.width,
                    height: r.height,
                    ...(a.kind === 'highlight'
                      ? { background: rgb(a.color, a.opacity) }
                      : { borderBottomColor: rgb(a.color, 1) }),
                  }}
                  title={`${a.kind} — ${a.author}`}
                />
              ))
            ),
          )}
      </div>

      <div className="redaction-overlay">
        {viewport && redactions?.map((mark) => {
          const [x1, y1, x2, y2] = viewport.convertToViewportRectangle([
            mark.rect.x,
            mark.rect.y,
            mark.rect.x + mark.rect.w,
            mark.rect.y + mark.rect.h,
          ]) as [number, number, number, number];
          return (
            <div
              key={mark.id}
              className="redaction-mark"
              style={{ left: Math.min(x1, x2), top: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) }}
              title="Marked for secure redaction - not yet removed"
              onPointerDown={(event) => event.stopPropagation()}
            >
              <span>MARKED - NOT REMOVED</span>
              <button
                type="button"
                aria-label="Remove redaction mark"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  useStore.getState().removeRedaction(tabId, mark.id);
                }}
              >
                ×
              </button>
            </div>
          );
        })}
        {redactionDrag && (
          <div
            className="redaction-draft"
            style={{
              left: Math.min(redactionDrag.startX, redactionDrag.x),
              top: Math.min(redactionDrag.startY, redactionDrag.y),
              width: Math.abs(redactionDrag.x - redactionDrag.startX),
              height: Math.abs(redactionDrag.y - redactionDrag.startY),
            }}
          />
        )}
      </div>

      <div ref={textRef} className="textLayer" />

      {viewport && (
        <FormLayer
          tabId={tabId}
          pageIndex={pageIndex}
          viewport={viewport}
          editable={editable}
          docVersion={docVersion}
        />
      )}

      <div className="search-overlay">
        {viewport &&
          pageText &&
          results.map((r) => {
            const isCurrent =
              currentResult != null && currentResult.page === r.page && currentResult.start === r.start;
            return rectsForRange(pageText, r.start, r.end, viewport).map((cr, i) => (
              <div
                key={`${r.start}-${i}`}
                ref={isCurrent && i === 0 ? currentRef : undefined}
                className={`search-hit${isCurrent ? ' current' : ''}`}
                style={{ left: cr.left, top: cr.top, width: cr.width, height: cr.height }}
              />
            ));
          })}
      </div>
    </div>
  );
}
