// Pure text-search primitives shared by the renderer search controller and the
// vitest suite. No DOM, no pdf.js.

export interface SearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  useRegex: boolean;
  /** Word-based typo tolerance; intentionally incompatible with regular expressions. */
  fuzzy?: boolean;
}

export interface MatchRange {
  start: number;
  end: number;
}

export interface TextIndexInput {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL?: boolean;
}

export interface TextPiece {
  str: string;
  start: number;
  transform: number[];
  width: number;
  height: number;
}

export interface PageText {
  fullText: string;
  items: TextPiece[];
}

const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;
const WORD_CHAR = '[\\p{L}\\p{N}_]';
const HYPHENS = new Set(['-', '\u2010', '\u2011', '\u2012', '\u2013', '\u2014', '\u2212']);
const PUNCTUATION_FOLD: Record<string, string> = {
  '\u2018': "'",
  '\u2019': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u2010': '-',
  '\u2011': '-',
  '\u2012': '-',
  '\u2013': '-',
  '\u2014': '-',
  '\u2212': '-',
};

export function escapeRegex(text: string): string {
  return text.replace(REGEX_SPECIALS, '\\$&');
}

interface FoldedText {
  text: string;
  starts: number[];
  ends: number[];
}

/**
 * Canonicalize literal-search text while retaining a UTF-16 offset map back
 * to the source. This makes ordinary Find tolerant of PDF line wrapping,
 * non-breaking spaces, compatibility glyphs, and typographic punctuation.
 */
export function foldSearchText(source: string): FoldedText {
  let text = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let i = 0;

  const append = (value: string, start: number, end: number) => {
    text += value;
    for (let unit = 0; unit < value.length; unit++) {
      starts.push(start);
      ends.push(end);
    }
  };

  while (i < source.length) {
    const point = source.codePointAt(i)!;
    const raw = String.fromCodePoint(point);
    const rawEnd = i + raw.length;

    if (raw === '\u00ad') {
      i = rawEnd;
      continue;
    }

    // A line-ending hyphen between two word characters is visual wrapping,
    // not part of the searchable word (for example "docu-\nment").
    if (HYPHENS.has(raw) && /[\p{L}\p{N}]$/u.test(text)) {
      const wrap = /^(?:\r\n|\r|\n)(?=[\p{L}\p{N}])/u.exec(source.slice(rawEnd));
      if (wrap) {
        i = rawEnd + wrap[0].length;
        continue;
      }
    }

    if (/\s/u.test(raw)) {
      let end = rawEnd;
      while (end < source.length) {
        const next = String.fromCodePoint(source.codePointAt(end)!);
        if (!/\s/u.test(next)) break;
        end += next.length;
      }
      append(' ', i, end);
      i = end;
      continue;
    }

    const folded = (PUNCTUATION_FOLD[raw] ?? raw).normalize('NFKC');
    append(folded, i, rawEnd);
    i = rawEnd;
  }

  return { text, starts, ends };
}

function compilePattern(query: string, opts: SearchOptions): RegExp | null {
  const sourceText = opts.useRegex ? query : foldSearchText(query).text;
  let source = opts.useRegex ? sourceText : escapeRegex(sourceText);
  if (opts.wholeWord) source = `(?<!${WORD_CHAR})(?:${source})(?!${WORD_CHAR})`;
  try {
    return new RegExp(source, opts.caseSensitive ? 'gu' : 'giu');
  } catch {
    return null;
  }
}

export function searchQueryError(query: string, opts: SearchOptions): string | null {
  if (opts.useRegex && opts.fuzzy) return 'Fuzzy search cannot be combined with regular expressions.';
  if (!query || !opts.useRegex) return null;
  return compilePattern(query, opts) ? null : 'Invalid regular expression.';
}

interface SearchWord {
  text: string;
  start: number;
  end: number;
}

function searchWords(text: string): SearchWord[] {
  const words: SearchWord[] = [];
  const pattern = /[\p{L}\p{N}_]+/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    words.push({ text: match[0], start: match.index, end: match.index + match[0].length });
  }
  return words;
}

function fuzzyDistanceLimit(length: number): number {
  if (length <= 4) return 0;
  if (length <= 8) return 1;
  if (length <= 14) return 2;
  return 3;
}

/** Bounded optimal-string-alignment distance, including one adjacent transposition. */
function fuzzyDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  const rows = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = 0; i <= a.length; i++) rows[i]![0] = i;
  for (let j = 0; j <= b.length; j++) rows[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(
        rows[i - 1]![j]! + 1,
        rows[i]![j - 1]! + 1,
        rows[i - 1]![j - 1]! + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, rows[i - 2]![j - 2]! + 1);
      }
      rows[i]![j] = value;
    }
  }
  return rows[a.length]![b.length]!;
}

function findFuzzyMatches(text: string, query: string, opts: SearchOptions, cap: number): MatchRange[] {
  const folded = foldSearchText(text);
  const queryWords = searchWords(foldSearchText(query).text);
  if (queryWords.length === 0) return [];
  const words = searchWords(folded.text);
  const normalize = (value: string) => opts.caseSensitive ? value : value.toLocaleLowerCase();
  const expected = queryWords.map((word) => normalize(word.text));
  const limits = expected.map((word) => fuzzyDistanceLimit(word.length));
  const out: MatchRange[] = [];

  for (let index = 0; index + expected.length <= words.length; index++) {
    let matches = true;
    for (let part = 0; part < expected.length; part++) {
      const actual = normalize(words[index + part]!.text);
      if (fuzzyDistance(expected[part]!, actual, limits[part]!) > limits[part]!) {
        matches = false;
        break;
      }
    }
    if (!matches) continue;
    const first = words[index]!;
    const last = words[index + expected.length - 1]!;
    out.push({
      start: folded.starts[first.start]!,
      end: folded.ends[last.end - 1]!,
    });
    if (out.length >= cap) break;
  }
  return out;
}

/**
 * Find all match ranges of `query` inside `text`. Returns [] for empty or
 * invalid queries (a bad user regex is not an error, just no matches).
 * Matches are capped to guard against pathological patterns.
 */
export function findMatches(text: string, query: string, opts: SearchOptions, cap = 5000): MatchRange[] {
  if (!query) return [];
  if (opts.fuzzy && !opts.useRegex) return findFuzzyMatches(text, query, opts, cap);
  const folded = opts.useRegex ? null : foldSearchText(text);
  const searchable = folded?.text ?? text;
  const re = compilePattern(query, opts);
  if (!re) return [];
  const out: MatchRange[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(searchable)) !== null) {
    if (m[0].length === 0) {
      const point = searchable.codePointAt(re.lastIndex);
      re.lastIndex += point !== undefined && point > 0xffff ? 2 : 1;
      continue;
    }
    if (folded) {
      const last = m.index + m[0].length - 1;
      out.push({ start: folded.starts[m.index]!, end: folded.ends[last]! });
    } else {
      out.push({ start: m.index, end: m.index + m[0].length });
    }
    if (out.length >= cap) break;
  }
  return out;
}

/** Resolve an optional 1-based search page filter; blank or "all" means every page. */
export function resolveSearchPages(filter: string, pageCount: number): number[] | string {
  const normalized = filter.trim();
  if (!normalized || normalized.toLocaleLowerCase() === 'all') {
    return Array.from({ length: pageCount }, (_, index) => index);
  }
  return parseRanges(normalized, pageCount);
}

function separatorBetween(previous: TextIndexInput, current: TextIndexInput): string {
  if (/\s$/u.test(previous.str) || /^\s/u.test(current.str)) return '';

  const [a = 0, b = 0, , , x = 0, y = 0] = previous.transform;
  const [, , , , currentX = 0, currentY = 0] = current.transform;
  const axisLength = Math.hypot(a, b);
  if (axisLength < 0.001 || !Number.isFinite(previous.width)) return '';

  const axisX = a / axisLength;
  const axisY = b / axisLength;
  const endX = x + axisX * previous.width;
  const endY = y + axisY * previous.width;
  const dx = currentX - endX;
  const dy = currentY - endY;
  const along = dx * axisX + dy * axisY;
  const across = Math.abs(-dx * axisY + dy * axisX);
  const fontHeight = Math.max(
    1,
    Math.hypot(previous.transform[2] ?? 0, previous.transform[3] ?? 0),
    previous.height,
  );

  if (across > Math.max(1.5, fontHeight * 0.45)) return '\n';
  return along > Math.max(0.75, fontHeight * 0.12) ? ' ' : '';
}

/**
 * Build the page-wide search string used by Find. Geometry is used to infer
 * missing separators, including when the text baseline is rotated 90/270°.
 */
export function buildPageText(rawItems: TextIndexInput[]): PageText {
  let fullText = '';
  const items: TextPiece[] = [];
  let previous: TextIndexInput | null = null;

  for (const raw of rawItems) {
    if (raw.str.length > 0) {
      if (previous && !/\s$/u.test(fullText)) fullText += separatorBetween(previous, raw);
      items.push({
        str: raw.str,
        start: fullText.length,
        transform: raw.transform,
        width: raw.width,
        height: raw.height,
      });
      fullText += raw.str;
      previous = raw;
    }
    if (raw.hasEOL && !/\n$/u.test(fullText)) fullText += '\n';
  }

  return { fullText, items };
}

/**
 * Parse a 1-based page-range expression like "1-3,7,9-12" against a page
 * count. Returns 0-based page indices in the order written, or an Error
 * message string. An open range end ("5-") runs to the last page.
 */
export function parseRanges(expr: string, pageCount: number): number[] | string {
  const out: number[] = [];
  const parts = expr.split(',').map((p) => p.trim()).filter((p) => p.length > 0);
  if (parts.length === 0) return 'Enter at least one page or range.';
  for (const part of parts) {
    const m = /^(\d+)\s*(?:-\s*(\d+)?)?$/.exec(part);
    if (!m) return `Invalid range: "${part}"`;
    const from = parseInt(m[1]!, 10);
    const hasDash = part.includes('-');
    const to = m[2] !== undefined ? parseInt(m[2], 10) : hasDash ? pageCount : from;
    if (from < 1 || to < from || to > pageCount) {
      return `Range "${part}" is outside 1–${pageCount}.`;
    }
    for (let p = from; p <= to; p++) out.push(p - 1);
  }
  return out;
}

/** A short text snippet surrounding a match, for the search results list. */
export function snippetAround(text: string, range: MatchRange, radius = 34): string {
  const start = Math.max(0, range.start - radius);
  const end = Math.min(text.length, range.end + radius);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return (prefix + text.slice(start, end).replace(/\s+/g, ' ') + suffix).trim();
}
