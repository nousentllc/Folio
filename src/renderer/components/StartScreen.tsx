import { useStore } from '../store';
import { openViaDialog, openPath, formatRecentTime } from '../actions';
import { Icon } from './Icon';

export function StartScreen(): JSX.Element {
  const recents = useStore((s) => s.recents);

  return (
    <div className="start-screen">
      <div className="start-inner">
        <div className="start-head">
          <img className="start-art" src="./assets/folio-owl.png" alt="Sketched owl reading a book" />
          <div>
            <h1>Folio</h1>
            <p className="start-tag">Local-first PDF workspace. Your documents never leave this machine.</p>
          </div>
        </div>

        <div className="quick-actions">
          <button className="qa-card" onClick={() => void openViaDialog()}>
            <Icon name="doc" size={22} />
            <strong>Open PDF…</strong>
            <span>or drop files anywhere in this window</span>
          </button>
          <button className="qa-card" onClick={() => useStore.setState({ modal: { kind: 'merge' } })}>
            <Icon name="duplicate" size={22} />
            <strong>Merge files</strong>
            <span>combine PDFs into one document</span>
          </button>
          <button className="qa-card" onClick={() => useStore.setState({ modal: { kind: 'split' } })}>
            <Icon name="extract" size={22} />
            <strong>Split file</strong>
            <span>every N pages or custom ranges</span>
          </button>
          <button className="qa-card" onClick={() => useStore.setState({ conversionOpen: true })}>
            <Icon name="search" size={22} />
            <strong>OCR & convert</strong>
            <span>searchable PDFs, images, text, HTML, and Office files</span>
          </button>
        </div>

        <div className="recents-head">
          <h2>Recent</h2>
          {recents.length > 0 && (
            <button
              className="text-btn"
              onClick={() =>
                void window.folio.clearRecents().then((r) => r.ok && useStore.setState({ recents: r.value }))
              }
            >
              Clear
            </button>
          )}
        </div>
        {recents.length === 0 ? (
          <div className="panel-empty">Files you open will appear here.</div>
        ) : (
          <div className="recents-grid">
            {recents.map((r) => (
              <div key={r.path} className="recent-card" onClick={() => void openPath(r.path)} title={r.path}>
                <div className="recent-top">
                  <Icon name="doc" size={18} />
                  <button
                    className={`icon-btn small pin${r.pinned ? ' on' : ''}`}
                    title={r.pinned ? 'Unpin' : 'Pin'}
                    onClick={(e) => {
                      e.stopPropagation();
                      void window.folio
                        .pinRecent(r.path, !r.pinned)
                        .then((res) => res.ok && useStore.setState({ recents: res.value }));
                    }}
                  >
                    <Icon name="pin" size={12} />
                  </button>
                  <button
                    className="icon-btn small"
                    title="Remove from list"
                    onClick={(e) => {
                      e.stopPropagation();
                      void window.folio
                        .removeRecent(r.path)
                        .then((res) => res.ok && useStore.setState({ recents: res.value }));
                    }}
                  >
                    <Icon name="close" size={12} />
                  </button>
                </div>
                <div className="recent-name">{r.name}</div>
                <div className="recent-meta">
                  {r.pageCount ? `${r.pageCount} pages · ` : ''}
                  {formatRecentTime(r)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
