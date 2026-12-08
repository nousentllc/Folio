import { useStore } from '../store';
import { closeTab } from '../actions';
import { runCommand } from '../commands';
import { Icon } from './Icon';

export function TabsBar(): JSX.Element {
  const tabs = useStore((s) => s.tabs);
  const activeId = useStore((s) => s.activeId);
  const setActive = useStore((s) => s.setActive);

  return (
    <div className="tabsbar">
      <div className="tabs">
        {tabs.map((t) => (
          <div
            key={t.id}
            className={`tab${t.id === activeId ? ' active' : ''}`}
            onClick={() => setActive(t.id)}
            title={t.path ?? t.title}
          >
            <Icon name="doc" size={13} />
            <span className="tab-title">{t.title}</span>
            {(t.dirtyOps || t.annots.length > 0 || Object.keys(t.formDrafts).length > 0 || t.redactions.length > 0) && (
              <span className="dirty-dot" title={t.redactions.length > 0 ? 'Areas marked - not yet securely removed' : 'Unsaved changes'} />
            )}
            <button
              className="tab-close"
              onClick={(e) => {
                e.stopPropagation();
                void closeTab(t.id);
              }}
              title="Close tab"
            >
              <Icon name="close" size={11} />
            </button>
          </div>
        ))}
      </div>
      <button className="icon-btn new-tab" onClick={() => runCommand('open')} title="Open PDF (⌘O)">
        <Icon name="plus" size={14} />
      </button>
      <div className="tabsbar-brand">Folio</div>
    </div>
  );
}
