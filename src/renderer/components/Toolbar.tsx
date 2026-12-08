import { useState, useEffect } from 'react';
import { ANNOT_COLORS, useStore, useActiveTab, type Tool } from '../store';
import { requestScroll } from '../actions';
import { runCommand } from '../commands';
import { Icon } from './Icon';

const TOOLS: { id: Tool; icon: string; label: string }[] = [
  { id: 'select', icon: 'cursor', label: 'Select text' },
  { id: 'highlight', icon: 'highlight', label: 'Highlight (select text)' },
  { id: 'underline', icon: 'underline', label: 'Underline (select text)' },
  { id: 'strikeout', icon: 'strikeout', label: 'Strike out (select text)' },
  { id: 'note', icon: 'note', label: 'Sticky note (click page)' },
  { id: 'redact', icon: 'redact', label: 'Mark secure redaction regions (drag on page)' },
];

export function Toolbar(): JSX.Element | null {
  const tab = useActiveTab();
  const tool = useStore((s) => s.tool);
  const color = useStore((s) => s.annotColor);
  const [pageInput, setPageInput] = useState('1');

  useEffect(() => {
    if (tab) setPageInput(String(tab.currentPage + 1));
  }, [tab?.currentPage, tab?.id]);

  if (!tab) return null;
  const st = useStore.getState();
  const canEdit = tab.editable && !tab.saving && !tab.mutating;

  const gotoPage = () => {
    const n = parseInt(pageInput, 10);
    if (Number.isInteger(n) && n >= 1 && n <= tab.pageCount) {
      requestScroll(tab.id, n - 1);
    } else {
      setPageInput(String(tab.currentPage + 1));
    }
  };

  return (
    <div className="toolbar">
      <button className="icon-btn" onClick={() => runCommand('toggle-sidebar')} title="Toggle sidebar (⌘B)">
        <Icon name="sidebar" />
      </button>
      <div className="tb-sep" />
      <button className="icon-btn" onClick={() => runCommand('prev-page')} title="Previous page">
        <Icon name="chevronL" />
      </button>
      <input
        className="page-input"
        value={pageInput}
        onChange={(e) => setPageInput(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && gotoPage()}
        onBlur={gotoPage}
        aria-label="Page number"
      />
      <span className="page-total">/ {tab.pageCount}</span>
      <button className="icon-btn" onClick={() => runCommand('next-page')} title="Next page">
        <Icon name="chevronR" />
      </button>
      <div className="tb-sep" />
      <button className="icon-btn" onClick={() => runCommand('zoom-out')} title="Zoom out (⌘-)">
        <Icon name="minus" />
      </button>
      <span className="zoom-label">{Math.round(tab.scale * 100)}%</span>
      <button className="icon-btn" onClick={() => runCommand('zoom-in')} title="Zoom in (⌘+)">
        <Icon name="plus" />
      </button>
      <button
        className={`text-btn${tab.zoomMode === 'fit-width' ? ' active' : ''}`}
        onClick={() => runCommand('fit-width')}
        title="Fit width (⌘1)"
      >
        Fit W
      </button>
      <button
        className={`text-btn${tab.zoomMode === 'fit-page' ? ' active' : ''}`}
        onClick={() => runCommand('fit-page')}
        title="Fit page (⌘2)"
      >
        Fit P
      </button>
      <div className="tb-sep" />
      <button
        className={`icon-btn${tab.viewMode === 'continuous' ? ' active' : ''}`}
        onClick={() => runCommand('view-continuous')}
        title="Continuous scrolling"
      >
        <Icon name="scroll" />
      </button>
      <button
        className={`icon-btn${tab.viewMode === 'single' ? ' active' : ''}`}
        onClick={() => runCommand('view-single')}
        title="Single page"
      >
        <Icon name="page" />
      </button>
      <button
        className={`icon-btn${tab.viewMode === 'two' ? ' active' : ''}`}
        onClick={() => runCommand('view-two')}
        title="Two pages"
      >
        <Icon name="columns" />
      </button>
      <button className="icon-btn" onClick={() => runCommand('view-presentation')} title="Presentation (⌘⇧F)">
        <Icon name="present" />
      </button>
      <button className="icon-btn" onClick={() => runCommand('rotate-view')} title="Rotate view (display only)">
        <Icon name="rotate" />
      </button>

      <div className="tb-flex" />

      {TOOLS.map((t) => (
        <button
          key={t.id}
          className={`icon-btn tool${tool === t.id ? ' active' : ''}`}
          onClick={() => useStore.setState({ tool: tool === t.id ? 'select' : t.id })}
          title={canEdit ? t.label : tab.saving ? 'Save in progress' : 'View-only document'}
          disabled={!canEdit && t.id !== 'select'}
        >
          <Icon name={t.icon} />
        </button>
      ))}
      {tab.redactions.length > 0 && (
        <button className="text-btn danger" onClick={() => runCommand('secure-redaction')} disabled={!canEdit} title="Review and export secure redacted copy">
          Verify {tab.redactions.length}
        </button>
      )}
      <div className="color-row">
        {ANNOT_COLORS.map((c, i) => (
          <button
            key={i}
            className={`color-swatch${c === color ? ' active' : ''}`}
            style={{ background: `rgb(${c.map((v) => Math.round(v * 255)).join(',')})` }}
            onClick={() => useStore.setState({ annotColor: c })}
            title="Annotation color"
          />
        ))}
      </div>

      <div className="tb-flex" />

      <button
        className={`icon-btn${tab.search.open ? ' active' : ''}`}
        onClick={() => st.patchSearch(tab.id, { open: !tab.search.open })}
        title="Search document text (⌘F / Ctrl+F)"
        aria-label="Search document text"
      >
        <Icon name="search" />
      </button>
      <button
        className="icon-btn"
        onClick={() => runCommand('organizer')}
        title={canEdit ? 'Organize pages (⌘⇧O)' : tab.saving ? 'Save in progress' : 'View-only document'}
        disabled={!canEdit}
      >
        <Icon name="organize" />
      </button>
      <button className="icon-btn" onClick={() => runCommand('doc-properties')} title="Document properties">
        <Icon name="info" />
      </button>
      <button
        className="text-btn primary"
        onClick={() => runCommand('save-as')}
        title="Save As… (⌘⇧S)"
        disabled={!canEdit}
      >
        <Icon name="save" size={13} /> Save As
      </button>
    </div>
  );
}
