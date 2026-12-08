import { useStore, useActiveTab, type LeftPanel } from '../store';
import { requestScroll } from '../actions';
import { runCommand } from '../commands';
import type { OutlineNode } from '../pdfService';
import { Thumb } from './Thumb';
import { Icon } from './Icon';

const PANELS: { id: LeftPanel; label: string }[] = [
  { id: 'thumbs', label: 'Pages' },
  { id: 'outline', label: 'Outline' },
  { id: 'annots', label: 'Annotations' },
];

function OutlineItem({ node, tabId, depth }: { node: OutlineNode; tabId: string; depth: number }): JSX.Element {
  return (
    <>
      <button
        className="outline-item"
        style={{ paddingLeft: 10 + depth * 14 }}
        disabled={node.pageIndex === null}
        onClick={() => node.pageIndex !== null && requestScroll(tabId, node.pageIndex)}
      >
        <span className="outline-title">{node.title}</span>
        {node.pageIndex !== null && <span className="outline-page">{node.pageIndex + 1}</span>}
      </button>
      {node.items.map((child, i) => (
        <OutlineItem key={i} node={child} tabId={tabId} depth={depth + 1} />
      ))}
    </>
  );
}

const KIND_LABEL: Record<string, string> = {
  highlight: 'Highlight',
  underline: 'Underline',
  strikeout: 'Strikeout',
  squiggly: 'Squiggly',
  note: 'Note',
};

export function SidebarLeft(): JSX.Element | null {
  const tab = useActiveTab();
  const panel = useStore((s) => s.leftPanel);

  if (!tab) return null;

  return (
    <div className="sidebar-left">
      <div className="panel-tabs">
        {PANELS.map((p) => (
          <button
            key={p.id}
            className={`panel-tab${panel === p.id ? ' active' : ''}`}
            onClick={() => useStore.setState({ leftPanel: p.id })}
          >
            {p.label}
          </button>
        ))}
      </div>

      {panel === 'thumbs' && (
        <div className="thumbs-list">
          {Array.from({ length: tab.pageCount }, (_, i) => (
            <button
              key={`${tab.docVersion}-${i}`}
              className={`thumb-item${i === tab.currentPage ? ' active' : ''}`}
              onClick={() => requestScroll(tab.id, i)}
            >
              <Thumb tabId={tab.id} pageIndex={i} width={110} docVersion={tab.docVersion} />
              <span className="thumb-num">{i + 1}</span>
            </button>
          ))}
        </div>
      )}

      {panel === 'outline' && (
        <div className="outline-list">
          {tab.outline === null ? (
            <div className="panel-empty">Loading outline…</div>
          ) : tab.outline.length === 0 ? (
            <div className="panel-empty">This document has no outline.</div>
          ) : (
            tab.outline.map((node, i) => <OutlineItem key={i} node={node} tabId={tab.id} depth={0} />)
          )}
        </div>
      )}

      {panel === 'annots' && (
        <div className="annots-list">
          {tab.annots.length === 0 && tab.redactions.length === 0 ? (
            <div className="panel-empty">
              No unsaved annotations or redaction marks.
              <br />
              <small>Redaction marks remain instructions until a verified secure rasterized copy is exported.</small>
            </div>
          ) : (
            <>
              {tab.annots.map((a) => (
                <div key={a.id} className="annot-item">
                  <span
                    className="annot-chip"
                    style={{ background: `rgb(${a.color.map((v) => Math.round(v * 255)).join(',')})` }}
                  />
                  <button className="annot-label" onClick={() => requestScroll(tab.id, a.pageIndex)}>
                    <strong>{KIND_LABEL[a.kind]}</strong> · p. {a.pageIndex + 1}
                    {a.contents ? <em> — {a.contents.slice(0, 60)}</em> : null}
                  </button>
                  <button
                    className="icon-btn small"
                    title="Remove annotation"
                    disabled={tab.saving || tab.mutating}
                    onClick={() => useStore.getState().removeAnnot(tab.id, a.id)}
                  >
                    <Icon name="trash" size={12} />
                  </button>
                </div>
              ))}
              {tab.redactions.length > 0 && <div className="annot-section-title">Marked - not removed</div>}
              {tab.redactions.map((mark) => (
                <div key={mark.id} className="annot-item redaction-list-item">
                  <span className="annot-chip" />
                  <button className="annot-label" onClick={() => requestScroll(tab.id, mark.pageIndex)}>
                    <strong>Secure redaction area</strong> · p. {mark.pageIndex + 1}
                  </button>
                  <button
                    className="icon-btn small"
                    title="Remove redaction mark"
                    disabled={tab.saving || tab.mutating}
                    onClick={() => useStore.getState().removeRedaction(tab.id, mark.id)}
                  >
                    <Icon name="trash" size={12} />
                  </button>
                </div>
              ))}
              {tab.redactions.length > 0 && (
                <button className="text-btn primary" disabled={tab.saving || tab.mutating} onClick={() => runCommand('secure-redaction')}>
                  Review and create secure copy…
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
