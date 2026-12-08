// Full-screen page organizer: multi-select, drag-and-drop reorder, rotate,
// delete, duplicate, insert (blank / from PDF), extract. Every button drives
// a real engine operation via actions.applyOps.
import { useEffect, useRef, useState } from 'react';
import type { PageOp } from '../../shared/models';
import * as pdf from '../pdfService';
import { applyOps, extractPagesFlow, undo, redo } from '../actions';
import { useStore, useActiveTab } from '../store';
import { Thumb } from './Thumb';
import { Icon } from './Icon';

let organizerAnnounced = false;

export function OrganizerView(): JSX.Element | null {
  const tab = useActiveTab();
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const dragPages = useRef<number[]>([]);
  const lastClicked = useRef<number>(-1);

  useEffect(() => {
    if (!organizerAnnounced) {
      organizerAnnounced = true;
      window.folio.smokeEvent('organizer-rendered');
    }
  }, []);

  if (!tab) return null;
  const count = tab.pageCount;
  const sel = [...selected].sort((a, b) => a - b);

  const run = async (ops: PageOp[]) => {
    if (busy) return;
    setBusy(true);
    const ok = await applyOps(tab.id, ops);
    setBusy(false);
    if (ok) setSelected(new Set());
  };

  const clickPage = (i: number, e: React.MouseEvent) => {
    const next = new Set(selected);
    if (e.shiftKey && lastClicked.current >= 0) {
      const [a, b] = [Math.min(lastClicked.current, i), Math.max(lastClicked.current, i)];
      for (let p = a; p <= b; p++) next.add(p);
    } else if (e.metaKey || e.ctrlKey) {
      if (next.has(i)) next.delete(i);
      else next.add(i);
      lastClicked.current = i;
    } else {
      next.clear();
      next.add(i);
      lastClicked.current = i;
    }
    setSelected(next);
  };

  const onDrop = () => {
    const at = dropAt;
    setDropAt(null);
    const moving = dragPages.current;
    dragPages.current = [];
    if (at === null || moving.length === 0) return;
    const rest: number[] = [];
    for (let i = 0; i < count; i++) if (!moving.includes(i)) rest.push(i);
    // insertion position among `rest`: number of non-moving pages before `at`
    let insertPos = 0;
    for (let i = 0; i < at; i++) if (!moving.includes(i)) insertPos++;
    const order = [...rest.slice(0, insertPos), ...moving, ...rest.slice(insertPos)];
    if (order.some((v, i) => v !== i)) void run([{ type: 'reorder', order }]);
  };

  const insertFromPdf = async (index: number) => {
    const res = await window.folio.openPdfsDialog();
    if (!res.ok || res.value.length === 0) return;
    const first = res.value[0]!;
    void run([{ type: 'insertFromPdf', index, path: first }]);
  };

  const insertBlank = (index: number) => {
    const size = pdf.pageSize(tab.id, tab.currentPage);
    void run([{ type: 'insertBlank', index, width: size.w, height: size.h }]);
  };

  const deleteSelected = async () => {
    if (sel.length === 0) return;
    const choice = await useStore
      .getState()
      .confirm(`Delete ${sel.length} page(s)?`, 'This edit is applied in memory; the file on disk is unchanged until you save.', [
        { id: 'delete', label: 'Delete pages', danger: true },
        { id: 'cancel', label: 'Cancel' },
      ]);
    if (choice === 'delete') void run([{ type: 'delete', pages: sel }]);
  };

  const insertIndex = sel.length > 0 ? sel[sel.length - 1]! + 1 : count;

  return (
    <div className="organizer">
      <div className="organizer-bar">
        <strong>Organize pages</strong>
        <span className="org-hint">
          {sel.length > 0 ? `${sel.length} selected` : 'Click to select · ⇧ range · ⌘ multi · drag to reorder'}
        </span>
        <div className="tb-flex" />
        <button className="text-btn" disabled={sel.length === 0 || busy} onClick={() => void run([{ type: 'rotate', pages: sel, delta: 270 }])}>
          ⟲ Rotate L
        </button>
        <button className="text-btn" disabled={sel.length === 0 || busy} onClick={() => void run([{ type: 'rotate', pages: sel, delta: 90 }])}>
          ⟳ Rotate R
        </button>
        <button className="text-btn" disabled={sel.length === 0 || busy} onClick={() => void run([{ type: 'duplicate', pages: sel }])}>
          <Icon name="duplicate" size={12} /> Duplicate
        </button>
        <button className="text-btn" disabled={sel.length === 0 || busy} onClick={() => void deleteSelected()}>
          <Icon name="trash" size={12} /> Delete
        </button>
        <button className="text-btn" disabled={sel.length === 0 || busy} onClick={() => void extractPagesFlow(tab.id, sel)}>
          <Icon name="extract" size={12} /> Extract…
        </button>
        <div className="tb-sep" />
        <button className="text-btn" disabled={busy} onClick={() => void insertFromPdf(insertIndex)}>
          + From PDF…
        </button>
        <button className="text-btn" disabled={busy} onClick={() => insertBlank(insertIndex)}>
          + Blank
        </button>
        <div className="tb-sep" />
        <button className="text-btn" disabled={!tab.canUndo || busy} onClick={() => undo(tab.id)}>
          Undo
        </button>
        <button className="text-btn" disabled={!tab.canRedo || busy} onClick={() => redo(tab.id)}>
          Redo
        </button>
        <button className="text-btn primary" onClick={() => useStore.setState({ organizerOpen: false })}>
          Done
        </button>
      </div>

      <div className="organizer-grid" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
        {Array.from({ length: count }, (_, i) => (
          <div
            key={`${tab.docVersion}-${i}`}
            className={`org-page${selected.has(i) ? ' selected' : ''}${dropAt === i ? ' drop-before' : ''}`}
            draggable
            onClick={(e) => clickPage(i, e)}
            onDragStart={() => {
              dragPages.current = selected.has(i) ? [...selected].sort((a, b) => a - b) : [i];
              if (!selected.has(i)) setSelected(new Set([i]));
            }}
            onDragOver={(e) => {
              e.preventDefault();
              const r = e.currentTarget.getBoundingClientRect();
              setDropAt(e.clientX < r.left + r.width / 2 ? i : i + 1);
            }}
          >
            <Thumb tabId={tab.id} pageIndex={i} width={150} docVersion={tab.docVersion} />
            <span className="org-num">{i + 1}</span>
          </div>
        ))}
        <div
          className={`org-endzone${dropAt === count ? ' drop-before' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDropAt(count);
          }}
        />
      </div>
    </div>
  );
}
