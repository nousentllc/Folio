export interface OcrSourceWord {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  context: string;
}

interface TsvRow {
  level: number;
  block: number;
  paragraph: number;
  line: number;
  left: number;
  top: number;
  width: number;
  height: number;
  confidence: number;
  text: string;
}

export function parseTsvWords(tsv: string): OcrSourceWord[] {
  const rows: TsvRow[] = [];
  for (const raw of tsv.split(/\r?\n/).slice(1)) {
    const cols = raw.split('\t');
    if (cols.length < 12 || Number(cols[0]) !== 5) continue;
    const text = cols.slice(11).join('\t').trim();
    if (!text) continue;
    const left = Number(cols[6]);
    const top = Number(cols[7]);
    const width = Number(cols[8]);
    const height = Number(cols[9]);
    const confidence = Number(cols[10]);
    if (![left, top, width, height, confidence].every(Number.isFinite) || width <= 0 || height <= 0) continue;
    rows.push({
      level: 5,
      block: Number(cols[2]),
      paragraph: Number(cols[3]),
      line: Number(cols[4]),
      left,
      top,
      width,
      height,
      confidence,
      text,
    });
  }
  const contexts = new Map<string, string>();
  for (const row of rows) {
    const key = `${row.block}:${row.paragraph}:${row.line}`;
    contexts.set(key, `${contexts.get(key) ?? ''}${contexts.has(key) ? ' ' : ''}${row.text}`);
  }
  return rows.map((row) => ({
    text: row.text,
    confidence: row.confidence,
    bbox: { x0: row.left, y0: row.top, x1: row.left + row.width, y1: row.top + row.height },
    context: contexts.get(`${row.block}:${row.paragraph}:${row.line}`) ?? row.text,
  }));
}

function rotatePoint(x: number, y: number, width: number, height: number, degrees: number): { x: number; y: number } {
  const radians = degrees * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const rotatedWidth = Math.abs(width * cos) + Math.abs(height * sin);
  const rotatedHeight = Math.abs(width * sin) + Math.abs(height * cos);
  const centeredX = x - width / 2;
  const centeredY = y - height / 2;
  return {
    x: cos * centeredX - sin * centeredY + rotatedWidth / 2,
    y: sin * centeredX + cos * centeredY + rotatedHeight / 2,
  };
}

/** Convert Tesseract CLI boxes (raw raster space) into its orientation-corrected image space. */
export function rotateSourceWords(
  words: OcrSourceWord[],
  imageWidth: number,
  imageHeight: number,
  appliedRotationDegrees: number,
): OcrSourceWord[] {
  if (Math.abs(appliedRotationDegrees) < 0.001) return words;
  return words.map((word) => {
    const corners = [
      rotatePoint(word.bbox.x0, word.bbox.y0, imageWidth, imageHeight, appliedRotationDegrees),
      rotatePoint(word.bbox.x1, word.bbox.y0, imageWidth, imageHeight, appliedRotationDegrees),
      rotatePoint(word.bbox.x0, word.bbox.y1, imageWidth, imageHeight, appliedRotationDegrees),
      rotatePoint(word.bbox.x1, word.bbox.y1, imageWidth, imageHeight, appliedRotationDegrees),
    ];
    return {
      ...word,
      bbox: {
        x0: Math.min(...corners.map((point) => point.x)),
        y0: Math.min(...corners.map((point) => point.y)),
        x1: Math.max(...corners.map((point) => point.x)),
        y1: Math.max(...corners.map((point) => point.y)),
      },
    };
  });
}
