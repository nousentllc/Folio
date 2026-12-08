import { useEffect, useRef } from 'react';
import { useStore, useActiveTab } from '../store';
import { runSearch, stepSearch, requestScroll } from '../actions';
import { Icon } from './Icon';

export function SearchBar(): JSX.Element | null {
  const tab = useActiveTab();
  const inputRef = useRef<HTMLInputElement>(null);
  const debounce = useRef<number>(0);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  if (!tab) return null;
  const s = useStore.getState();
  const { search } = tab;

  const trigger = () => {
    window.clearTimeout(debounce.current);
    debounce.current = window.setTimeout(() => void runSearch(tab.id), 250);
  };

  const toggle = (key: 'caseSensitive' | 'wholeWord' | 'useRegex' | 'fuzzy') => {
    const patch: Partial<typeof search> = { [key]: !search[key] };
    if (key === 'useRegex' && !search.useRegex) patch.fuzzy = false;
    if (key === 'fuzzy' && !search.fuzzy) patch.useRegex = false;
    s.patchSearch(tab.id, patch);
    trigger();
  };

  return (
    <div className="searchbar">
      <div className="search-row">
        <Icon name="search" size={13} />
        <input
          ref={inputRef}
          value={search.query}
          placeholder="Search text in all pages…"
          aria-label="Search document text"
          onChange={(e) => {
            s.patchSearch(tab.id, { query: e.target.value });
            trigger();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') stepSearch(tab.id, e.shiftKey ? -1 : 1);
            if (e.key === 'Escape') s.patchSearch(tab.id, { open: false });
          }}
        />
        <span className="search-count">
          {search.running ? '…' : search.results.length === 0 ? '0' : `${search.current + 1} / ${search.results.length}`}
        </span>
        <button className="icon-btn small" onClick={() => stepSearch(tab.id, -1)} title="Previous (⇧Enter)">
          <Icon name="chevronL" size={12} />
        </button>
        <button className="icon-btn small" onClick={() => stepSearch(tab.id, 1)} title="Next (Enter)">
          <Icon name="chevronR" size={12} />
        </button>
        <button className="icon-btn small" onClick={() => s.patchSearch(tab.id, { open: false })} title="Close (Esc)">
          <Icon name="close" size={12} />
        </button>
      </div>
      <div className="search-opts">
        <button className={`opt${search.caseSensitive ? ' on' : ''}`} onClick={() => toggle('caseSensitive')} title="Case sensitive">
          Aa
        </button>
        <button className={`opt${search.wholeWord ? ' on' : ''}`} onClick={() => toggle('wholeWord')} title="Whole word">
          ⌊w⌋
        </button>
        <button className={`opt${search.useRegex ? ' on' : ''}`} onClick={() => toggle('useRegex')} title="Regular expression">
          .*
        </button>
        <button className={`opt${search.fuzzy ? ' on' : ''}`} onClick={() => toggle('fuzzy')} title="Typo-tolerant word search">
          ≈
        </button>
        <input
          className="search-pages"
          value={search.pageFilter}
          placeholder="Pages: all"
          aria-label="Search page range"
          title="Limit search to pages, for example 1-3,7"
          onChange={(event) => {
            s.patchSearch(tab.id, { pageFilter: event.target.value });
            trigger();
          }}
        />
      </div>
      {search.error && <div className="search-error" role="alert">{search.error}</div>}
      {!search.running && !search.error && search.query && search.results.length === 0 && (
        <div className="search-empty">No matching text in this document.</div>
      )}
      {search.results.length > 0 && (
        <div className="search-results">
          {search.results.slice(0, 200).map((r, i) => (
            <button
              key={`${r.page}-${r.start}`}
              className={`search-result${i === search.current ? ' active' : ''}`}
              onClick={() => {
                s.patchSearch(tab.id, { current: i });
                requestScroll(tab.id, r.page);
              }}
            >
              <span className="sr-page">p. {r.page + 1}</span>
              <span className="sr-snippet">{r.snippet}</span>
            </button>
          ))}
          {search.results.length > 200 && (
            <div className="panel-empty">Showing first 200 of {search.results.length} matches.</div>
          )}
        </div>
      )}
    </div>
  );
}
