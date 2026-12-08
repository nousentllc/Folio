import { createCanvas, loadImage } from '@napi-rs/canvas';

/**
 * Estimate the small rotation that best straightens horizontal text lines.
 * Quarter-turn orientation is handled separately by Tesseract OSD.
 */
export async function estimateDeskewDegrees(imagePath: string): Promise<number> {
  const image = await loadImage(imagePath);
  const scale = Math.min(1, 1100 / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height).data;

  let luminanceSum = 0;
  let luminanceCount = 0;
  for (let y = 0; y < height; y += 3) {
    for (let x = 0; x < width; x += 3) {
      const offset = (y * width + x) * 4;
      luminanceSum += pixels[offset]! * 0.299 + pixels[offset + 1]! * 0.587 + pixels[offset + 2]! * 0.114;
      luminanceCount++;
    }
  }
  const mean = luminanceCount > 0 ? luminanceSum / luminanceCount : 255;
  const threshold = Math.max(70, Math.min(210, mean * 0.82));
  const points: [number, number][] = [];
  const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / 300_000)));
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const offset = (y * width + x) * 4;
      const luminance = pixels[offset]! * 0.299 + pixels[offset + 1]! * 0.587 + pixels[offset + 2]! * 0.114;
      if (luminance < threshold) points.push([x - width / 2, y - height / 2]);
    }
  }
  if (points.length < 200) return 0;

  const score = (degrees: number): number => {
    const radians = degrees * Math.PI / 180;
    const sin = Math.sin(radians);
    const cos = Math.cos(radians);
    const bins = new Float64Array(height + width + 4);
    const offset = (height + width) / 2;
    for (const [x, y] of points) {
      const projected = Math.round(y * cos + x * sin + offset);
      if (projected >= 0 && projected < bins.length) bins[projected]++;
    }
    let total = 0;
    for (const value of bins) total += value * value;
    return total;
  };

  const zeroScore = score(0);
  let bestDegrees = 0;
  let bestScore = zeroScore;
  for (let degrees = -5; degrees <= 5.0001; degrees += 0.25) {
    const candidate = score(degrees);
    if (candidate > bestScore) {
      bestScore = candidate;
      bestDegrees = degrees;
    }
  }
  if (Math.abs(bestDegrees) < 0.3 || bestScore < zeroScore * 1.01) return 0;
  return Math.round(bestDegrees * 100) / 100;
}
