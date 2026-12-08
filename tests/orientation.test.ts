import { describe, expect, it } from 'vitest';
import { verticalWordFraction } from '../src/main/jobs/tesseractWasm';

const word = (text: string, w: number, h: number) => ({ text, bbox: { x0: 0, y0: 0, x1: w, y1: h } });

describe('verticalWordFraction', () => {
  it('is near zero for upright text', () => {
    expect(verticalWordFraction(Array.from({ length: 10 }, () => word('folio', 80, 20)))).toBe(0);
  });
  it('is near one for quarter-turned text', () => {
    expect(verticalWordFraction(Array.from({ length: 10 }, () => word('folio', 20, 80)))).toBe(1);
  });
  it('ignores short tokens and refuses to judge tiny samples', () => {
    expect(verticalWordFraction([word('l', 2, 20), word('folio', 20, 80)])).toBe(0);
  });
});
