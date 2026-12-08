import type { OcrReviewToken } from '../../shared/models';

export interface PdfCropBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}

/**
 * Build a context crop around journaled OCR geometry. Padding follows the
 * token baseline, so quarter-turn words receive useful left/right context
 * before the raster is rotated upright for review.
 */
export function ocrTokenCropBounds(
  token: OcrReviewToken,
  pageWidth: number,
  pageHeight: number,
): PdfCropBounds {
  const radians = token.rotationDegrees * Math.PI / 180;
  const along = { x: Math.cos(radians), y: Math.sin(radians) };
  const up = { x: -Math.sin(radians), y: Math.cos(radians) };
  const alongPadding = Math.max(48, token.fontSize * 7);
  const acrossPadding = Math.max(16, token.fontSize * 1.8);
  const bottom = -token.fontSize * 0.22 - acrossPadding;
  const top = token.fontSize * 1.18 + acrossPadding;
  const left = -alongPadding;
  const right = token.width + alongPadding;
  const point = (u: number, v: number): Point => ({
    x: token.x + along.x * u + up.x * v,
    y: token.y + along.y * u + up.y * v,
  });
  const corners = [point(left, bottom), point(right, bottom), point(left, top), point(right, top)];
  const minX = Math.max(0, Math.min(...corners.map((corner) => corner.x)));
  const minY = Math.max(0, Math.min(...corners.map((corner) => corner.y)));
  const maxX = Math.min(pageWidth, Math.max(...corners.map((corner) => corner.x)));
  const maxY = Math.min(pageHeight, Math.max(...corners.map((corner) => corner.y)));
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}
