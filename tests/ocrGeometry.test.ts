import { describe, expect, it } from 'vitest';
import { mapOcrWordGeometry } from '../src/main/jobs/searchablePdf';
import { rotateSourceWords } from '../src/main/jobs/ocrWords';

describe('OCR word geometry', () => {
  it('maps a counter-rotated quarter-turn box back to a vertical source baseline', () => {
    const token = mapOcrWordGeometry({
      word: {
        text: 'Quarter',
        confidence: 72,
        bbox: { x0: 100, y0: 200, x1: 300, y1: 260 },
        context: 'Quarter turn text',
      },
      pageIndex: 0,
      tokenIndex: 0,
      imageWidth: 1000,
      imageHeight: 1600,
      appliedRotationDegrees: -90,
      pageWidth: 500,
      pageHeight: 800,
    });
    expect(token.rotationDegrees).toBeCloseTo(-90, 5);
    expect(token.x).toBeCloseTo(374.2, 1);
    expect(token.y).toBeCloseTo(750, 1);
    expect(token.width).toBeCloseTo(100, 1);
    expect(token.fontSize).toBeCloseTo(25.8, 1);
  });

  it('normalizes native raw quarter-turn boxes before inverse mapping', () => {
    const [normalized] = rotateSourceWords([{
      text: 'Native',
      confidence: 96,
      bbox: { x0: 740, y0: 100, x1: 800, y1: 300 },
      context: 'Native quarter turn',
    }], 1000, 1600, -90);
    expect(normalized?.bbox.x0).toBeCloseTo(100, 5);
    expect(normalized?.bbox.y0).toBeCloseTo(200, 5);
    expect(normalized?.bbox.x1).toBeCloseTo(300, 5);
    expect(normalized?.bbox.y1).toBeCloseTo(260, 5);
  });

  it('maps an ordinary word to a horizontal PDF baseline', () => {
    const token = mapOcrWordGeometry({
      word: {
        text: 'Folio',
        confidence: 95,
        bbox: { x0: 100, y0: 120, x1: 300, y1: 180 },
        context: 'Folio text',
      },
      pageIndex: 1,
      tokenIndex: 2,
      imageWidth: 1000,
      imageHeight: 1600,
      appliedRotationDegrees: 0,
      pageWidth: 500,
      pageHeight: 800,
    });
    expect(token.rotationDegrees).toBeCloseTo(0, 5);
    expect(token.x).toBeCloseTo(50, 1);
    expect(token.width).toBeCloseTo(100, 1);
    expect(token.id).toBe('p2-w3');
  });
});
