// Minimal inline icon set (16×16 stroke icons) — no external assets.
const PATHS: Record<string, JSX.Element> = {
  sidebar: <><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" /><line x1="5.5" y1="2.5" x2="5.5" y2="13.5" /></>,
  chevronL: <polyline points="9.5,3.5 5.5,8 9.5,12.5" />,
  chevronR: <polyline points="6.5,3.5 10.5,8 6.5,12.5" />,
  plus: <><line x1="8" y1="2.5" x2="8" y2="13.5" /><line x1="2.5" y1="8" x2="13.5" y2="8" /></>,
  minus: <line x1="2.5" y1="8" x2="13.5" y2="8" />,
  close: <><line x1="3.5" y1="3.5" x2="12.5" y2="12.5" /><line x1="12.5" y1="3.5" x2="3.5" y2="12.5" /></>,
  search: <><circle cx="7" cy="7" r="4.5" /><line x1="10.5" y1="10.5" x2="14" y2="14" /></>,
  highlight: <><rect x="2.5" y="8.5" width="11" height="4" rx="1" fill="currentColor" stroke="none" opacity="0.5" /><path d="M4.5 8.5 L9 2.5 L12.5 5 L9.5 8.5" /></>,
  underline: <><path d="M4 3 v5 a4 4 0 0 0 8 0 V3" /><line x1="3" y1="13.5" x2="13" y2="13.5" /></>,
  strikeout: <><path d="M12 4.5 A4.5 3 0 0 0 4.5 6 M4 11.5 A4.5 3 0 0 0 11.5 10" /><line x1="2" y1="8" x2="14" y2="8" /></>,
  note: <path d="M2.5 3.5 h11 v7 h-5 l-3 3 v-3 h-3 z" />,
  redact: <><rect x="2" y="4" width="12" height="8" rx="1" fill="currentColor" stroke="none" /><line x1="3" y1="2" x2="13" y2="14" stroke="currentColor" /></>,
  organize: <><rect x="2" y="2" width="5" height="5.5" rx="0.5" /><rect x="9" y="2" width="5" height="5.5" rx="0.5" /><rect x="2" y="9.5" width="5" height="5.5" rx="0.5" /><rect x="9" y="9.5" width="5" height="5.5" rx="0.5" strokeDasharray="2 1.5" /></>,
  rotate: <><path d="M12.5 6 A5 5 0 1 0 13 9.5" /><polyline points="12.5,2.5 12.5,6 9,6" /></>,
  info: <><circle cx="8" cy="8" r="6" /><line x1="8" y1="7" x2="8" y2="11.2" /><circle cx="8" cy="4.8" r="0.4" fill="currentColor" /></>,
  save: <><path d="M3 2.5 h8 l2.5 2.5 v8.5 h-10.5 z" /><rect x="5" y="9" width="6" height="4" /><rect x="5.5" y="2.5" width="5" height="3.5" /></>,
  trash: <><path d="M3.5 4.5 h9 M6.5 4.5 v-2 h3 v2 M4.5 4.5 l0.6 9 h5.8 l0.6 -9" /></>,
  duplicate: <><rect x="4.5" y="4.5" width="9" height="9" rx="1" /><path d="M11.5 2.5 h-9 v9" /></>,
  extract: <><rect x="2.5" y="2.5" width="8" height="11" rx="1" /><path d="M10 8 h4.5 M12.5 5.5 L15 8 l-2.5 2.5" /></>,
  cursor: <path d="M4.5 2.5 L12 9 L8.5 9.5 L10 13.5 L8 14.2 L6.5 10.2 L4.5 12.5 z" />,
  doc: <><path d="M3.5 1.5 h6 l3 3 v10 h-9 z" /><path d="M9.5 1.5 v3 h3" /></>,
  folder: <path d="M1.5 3.5 h5 l1.5 2 h6.5 v7 h-13 z" />,
  pin: <><path d="M8 1.5 l2 4 4 0.8 -3 3 0.7 4.2 -3.7 -2 -3.7 2 0.7 -4.2 -3 -3 4 -0.8 z" /></>,
  columns: <><rect x="1.5" y="3" width="6" height="10" rx="0.5" /><rect x="8.5" y="3" width="6" height="10" rx="0.5" /></>,
  page: <rect x="4" y="2" width="8" height="12" rx="0.5" />,
  scroll: <><rect x="4" y="1" width="8" height="6" rx="0.5" /><rect x="4" y="9" width="8" height="6" rx="0.5" /></>,
  present: <><rect x="1.5" y="2.5" width="13" height="9" rx="1" /><path d="M8 11.5 v2 M5.5 15 h5" /></>,
};

export function Icon({ name, size = 16 }: { name: string; size?: number }): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {PATHS[name] ?? <circle cx="8" cy="8" r="5" />}
    </svg>
  );
}
