import { useEffect, useMemo, useRef, useState } from 'react';
import { commands, runCommand } from '../commands';
import { useStore } from '../store';

function score(title: string, query: string): number {
  const t = title.toLowerCase();
  const q = query.toLowerCase();
  if (!q) return 1;
  if (t.includes(q)) return 100 - t.indexOf(q);
  // subsequence match
  let ti = 0;
  let hits = 0;
  for (const ch of q) {
    const at = t.indexOf(ch, ti);
    if (at === -1) return -1;
    hits += 1;
    ti = at + 1;
  }
  return hits;
}

export function CommandPalette(): JSX.Element {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => inputRef.current?.focus(), []);

  const visible = useMemo(() => {
    return commands
      .filter((c) => !c.hidden)
      .map((c) => ({ c, s: score(c.title, query) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 12)
      .map((x) => x.c);
  }, [query]);

  const run = (id: string) => {
    useStore.setState({ paletteOpen: false });
    runCommand(id);
  };

  return (
    <div className="overlay" onMouseDown={() => useStore.setState({ paletteOpen: false })}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          value={query}
          placeholder="Type a command…"
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') setIndex((i) => Math.min(i + 1, visible.length - 1));
            else if (e.key === 'ArrowUp') setIndex((i) => Math.max(i - 1, 0));
            else if (e.key === 'Enter' && visible[index]) run(visible[index]!.id);
            else if (e.key === 'Escape') useStore.setState({ paletteOpen: false });
          }}
        />
        <div className="palette-list">
          {visible.map((c, i) => (
            <button
              key={c.id}
              className={`palette-item${i === index ? ' active' : ''}`}
              onMouseEnter={() => setIndex(i)}
              onClick={() => run(c.id)}
            >
              <span>{c.title}</span>
              {c.shortcut && <kbd>{c.shortcut}</kbd>}
            </button>
          ))}
          {visible.length === 0 && <div className="panel-empty">No matching command.</div>}
        </div>
      </div>
    </div>
  );
}
