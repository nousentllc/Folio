import { describe, expect, it } from 'vitest';
import { parsePageRanges } from '../src/shared/pageRanges';

describe('OCR page range parser', () => {
  it('normalizes ranges, individual pages, whitespace, and duplicates', () => {
    expect(parsePageRanges('3, 1-2, 2, 7-8', 8)).toEqual([0, 1, 2, 6, 7]);
  });

  it.each(['', '0', '3-2', 'one', '1-', '1,,2'])('rejects invalid selection %j', (value) => {
    expect(() => parsePageRanges(value, 8)).toThrow();
  });

  it('rejects pages outside the document', () => {
    expect(() => parsePageRanges('1,9', 8)).toThrow('outside');
  });
});
