// The scrolling document canvas: page shells with reserved space, lazy
// mounting of PageView for (near-)visible pages, fit-mode scale computation,
// scroll-position tracking, selection-to-annotation, and presentation mode.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PdfRect } from '../../shared/models';
import * as pdf from '../pdfService';
import { pageViewports } from '../pdfService';
import { useStore, useActiveTab, type LocalAnnot } from '../store';
import { PageView } from './PageView';

const PAGE_GAP = 16;
const PAD = 24;

export function DocumentView(): JSX.Element | null {
  const tab = useActiveTab();
  const presentation = useStore((s) => s.presentation);
  const tool = useStore((s) => s.tool);
  const containerRef = useRef<HTMLDivElement>(null);
  const shellRefs = useRef(new Map<number, HTMLDivElement>());
  const [visible, setVisible] = useState<Set<number>>(() => new Set([0, 1, 2]));
  const lastScrollNonce = useRef(0);

  const viewMode = presentation ? 'single' : (tab?.viewMode ?? 'continuous');

  // ---- fit-mode scale ----
  const computeScale = useCallback(() => {
    if (!tab || tab.zoomMode === 'custom') return;
    const el = containerRef.current;
    if (!el || !pdf.hasDoc(tab.id)) return;
    const size = pdf.pageSize(tab.id, tab.currentPage);
    const swap = tab.viewRotation % 180 !== 0;
    const w = swap ? size.h : size.w;
    const h = swap ? size.w : size.h;
    const cols = viewMode === 'two' ? 2 : 1;
    const availW = (el.clientWidth - PAD * 2 - (cols - 1) * PAGE_GAP) / cols;
    const availH = el.clientHeight - PAD * 2;
    let scale = availW / w;
    if (tab.zoomMode === 'fit-page' || presentation) scale = Math.min(scale, availH / h);
    scale = Math.min(6, Math.max(0.2, scale));
    if (Math.abs(scale - tab.scale) > 0.002) {
      useStore.getState().patchTab(tab.id, { scale });
    }
  }, [tab?.id, tab?.zoomMode, tab?.viewRotation, tab?.scale, tab?.currentPage, viewMode, presentation]);

  useEffect(() => {
    computeScale();
    const el = containerRef.current;
    if (!el) return;
    let frame = 0;
    const ro = new ResizeObserver(() => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        computeScale();
      });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [computeScale]);

  // ---- visibility tracking ----
  useEffect(() => {
    if (!tab) return;
    const el = containerRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        setVisible((prev) => {
          const next = new Set(prev);
          for (const entry of entries) {
            const idx = Number((entry.target as HTMLElement).dataset.page);
            if (entry.isIntersecting) next.add(idx);
            else next.delete(idx);
          }
          return next;
        });
      },
      { root: el, rootMargin: '900px 0px' },
    );
    for (const shellEl of shellRefs.current.values()) io.observe(shellEl);
    return () => io.disconnect();
  }, [tab?.id, tab?.pageCount, tab?.docVersion, viewMode]);

  // ---- scroll requests (page navigation) ----
  useEffect(() => {
    if (!tab?.scrollRequest) return;
    if (tab.scrollRequest.nonce === lastScrollNonce.current) return;
    lastScrollNonce.current = tab.scrollRequest.nonce;
    if (viewMode === 'single') return; // single mode renders currentPage directly
    const shellEl = shellRefs.current.get(tab.scrollRequest.page);
    const container = containerRef.current;
    if (shellEl && container) {
      // Scroll only the viewer container — never ancestors/app chrome.
      const top = shellEl.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - PAGE_GAP;
      container.scrollTo({ top });
    }
  }, [tab?.scrollRequest, viewMode]);

  // ---- current page tracking + remembered reading position ----
  const scrollTimer = useRef<number>(0);
  const positionTimer = useRef<number>(0);
  const onScroll = () => {
    if (!tab || viewMode === 'single') return;
    window.clearTimeout(scrollTimer.current);
    scrollTimer.current = window.setTimeout(() => {
      const el = containerRef.current;
      if (!el) return;
      const target = el.getBoundingClientRect().top + 120;
      let best = tab.currentPage;
      let bestDist = Infinity;
      for (const [idx, shellEl] of shellRefs.current) {
        const r = shellEl.getBoundingClientRect();
        if (r.bottom < target - r.height || r.top > target + el.clientHeight) continue;
        const dist = Math.abs(r.top - target);
        if (dist < bestDist) {
          bestDist = dist;
          best = idx;
        }
      }
      if (best !== tab.currentPage) {
        useStore.getState().patchTab(tab.id, { currentPage: best });
        if (tab.path) {
          const tabPath = tab.path;
          window.clearTimeout(positionTimer.current);
          positionTimer.current = window.setTimeout(() => {
            void window.folio.savePosition(tabPath, best);
          }, 800);
        }
      }
    }, 120);
  };

  // ---- selection → markup annotation ----
  const onMouseUp = () => {
    const st = useStore.getState();
    const t = st.tool;
    if (!tab || !tab.editable || tab.saving || tab.mutating) return;
    if (t !== 'highlight' && t !== 'underline' && t !== 'strikeout') return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const rects = Array.from(sel.getRangeAt(0).getClientRects()).filter((r) => r.width > 1 && r.height > 1);
    if (rects.length === 0) return;
    const byPage = new Map<number, PdfRect[]>();
    for (const r of rects) {
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      for (const [idx, shellEl] of shellRefs.current) {
        const canvas = shellEl.querySelector('canvas');
        if (!canvas) continue;
        const er = canvas.getBoundingClientRect();
        if (cx < er.left || cx > er.right || cy < er.top || cy > er.bottom) continue;
        const vp = pageViewports.get(`${tab.id}:${idx}`);
        if (!vp) break;
        const p1 = vp.convertToPdfPoint(r.left - er.left, r.top - er.top) as [number, number];
        const p2 = vp.convertToPdfPoint(r.right - er.left, r.bottom - er.top) as [number, number];
        const rect: PdfRect = {
          x: Math.min(p1[0], p2[0]),
          y: Math.min(p1[1], p2[1]),
          w: Math.abs(p2[0] - p1[0]),
          h: Math.abs(p2[1] - p1[1]),
        };
        const list = byPage.get(idx) ?? [];
        // skip duplicates fully contained in an existing rect
        if (!list.some((o) => rect.x >= o.x - 1 && rect.y >= o.y - 1 && rect.x + rect.w <= o.x + o.w + 1 && rect.y + rect.h <= o.y + o.h + 1)) {
          list.push(rect);
        }
        byPage.set(idx, list);
        break;
      }
    }
    for (const [pageIndex, prects] of byPage) {
      if (prects.length === 0) continue;
      const annot: LocalAnnot = {
        id: crypto.randomUUID(),
        kind: t,
        pageIndex,
        rects: prects,
        color: st.annotColor,
        opacity: t === 'highlight' ? 0.45 : 0.9,
        author: st.settings.authorName,
        createdAt: Date.now(),
      };
      st.addAnnot(tab.id, annot);
    }
    sel.removeAllRanges();
  };

  // ---- presentation mode fullscreen ----
  useEffect(() => {
    const el = containerRef.current;
    if (presentation && el && !document.fullscreenElement) {
      el.requestFullscreen().catch(() => useStore.setState({ presentation: false }));
    }
    const onFsChange = () => {
      if (!document.fullscreenElement) useStore.setState({ presentation: false });
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [presentation]);

  const pages: number[] = useMemo(() => {
    if (!tab) return [];
    if (viewMode === 'single') return [tab.currentPage];
    return Array.from({ length: tab.pageCount }, (_, i) => i);
  }, [tab?.pageCount, tab?.currentPage, viewMode]);

  if (!tab) return null;

  const scale = tab.scale;
  const swap = tab.viewRotation % 180 !== 0;

  return (
    <div
      ref={containerRef}
      className={`docview mode-${viewMode}${presentation ? ' fullscreen' : ''} tool-${tool}`}
      onScroll={onScroll}
      onMouseUp={onMouseUp}
    >
      <div className={`pages ${viewMode}`}>
        {pages.map((i) => {
          const size = pdf.pageSize(tab.id, i);
          const w = Math.floor((swap ? size.h : size.w) * scale);
          const h = Math.floor((swap ? size.w : size.h) * scale);
          const show = viewMode === 'single' || visible.has(i);
          return (
            <div
              key={`${tab.docVersion}-${i}`}
              className="page-shell"
              data-page={i}
              style={{ width: w, minHeight: h }}
              ref={(el) => {
                if (el) shellRefs.current.set(i, el);
                else shellRefs.current.delete(i);
              }}
            >
              {show && (
                <PageView
                  tabId={tab.id}
                  pageIndex={i}
                  scale={scale}
                  viewRotation={tab.viewRotation}
                  docVersion={tab.docVersion}
                  editable={tab.editable && !tab.saving && !tab.mutating}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
