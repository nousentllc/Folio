// Lazy page thumbnail: renders its canvas only once scrolled into view.
// Shared by the sidebar thumbnail panel and the page organizer.
import { useEffect, useRef, useState } from 'react';
import * as pdf from '../pdfService';

interface Props {
  tabId: string;
  pageIndex: number;
  width: number;
  docVersion: number;
}

export function Thumb({ tabId, pageIndex, width, docVersion }: Props): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [rendered, setRendered] = useState(false);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setVisible(true);
      },
      { rootMargin: '400px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || rendered) return;
    let cancelled = false;
    (async () => {
      const page = await pdf.getPage(tabId, pageIndex);
      if (cancelled || !canvasRef.current) return;
      const base = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: width / base.width });
      const canvas = canvasRef.current;
      const output = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(vp.width * output);
      canvas.height = Math.floor(vp.height * output);
      canvas.style.width = `${Math.floor(vp.width)}px`;
      canvas.style.height = `${Math.floor(vp.height)}px`;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) return;
      await page.render({
        canvasContext: ctx,
        viewport: vp,
        transform: output !== 1 ? [output, 0, 0, output, 0, 0] : undefined,
      }).promise;
      if (!cancelled) setRendered(true);
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [visible, rendered, tabId, pageIndex, width, docVersion]);

  const size = pdf.pageSize(tabId, pageIndex);
  const h = Math.round((size.h / size.w) * width);

  return (
    <div ref={rootRef} className="thumb-canvas" style={{ width, height: h }}>
      <canvas ref={canvasRef} />
      {!rendered && <div className="thumb-placeholder" />}
    </div>
  );
}
