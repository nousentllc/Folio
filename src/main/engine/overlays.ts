// Additive single-line text overlays. Geometry is planned in displayed page
// space, then inverse-mapped through the page's intrinsic /Rotate value into
// PDF user space. The target document is not mutated until every page, string,
// and placement has passed validation.
import {
  degrees,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  rgb,
  StandardFonts,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib';
import type { TextOverlayPlacement, TextOverlaySpec } from '../../shared/models';
import { EngineError } from './errors';

const DEFAULT_MARGIN = 24;
const PLACEMENTS = new Set<TextOverlayPlacement>([
  'top-left',
  'top-center',
  'top-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
  'center',
]);
const FT = PDFName.of('FT');
const SIG = PDFName.of('Sig');
const TYPE = PDFName.of('Type');
const BYTE_RANGE = PDFName.of('ByteRange');
const CONTENTS = PDFName.of('Contents');
const USER_UNIT = PDFName.of('UserUnit');

type QuarterTurn = 0 | 90 | 180 | 270;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PageGeometry {
  crop: Rect;
  intrinsicRotation: QuarterTurn;
  userUnit: number;
  displayWidth: number;
  displayHeight: number;
}

interface PreparedOverlay {
  page: PDFPage;
  text: string;
  x: number;
  y: number;
  rawFontSize: number;
  pdfRotation: number;
}

function invalid(detail: string): never {
  throw new EngineError('INVALID_OP', `Cannot add text overlay: ${detail}`);
}

function finite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid(`${label} must be a finite number.`);
  return value;
}

function normalizeDegrees(value: number): number {
  return ((value % 360) + 360) % 360;
}

function quarterTurn(value: number, pageIndex: number): QuarterTurn {
  const normalized = normalizeDegrees(value);
  if (normalized !== 0 && normalized !== 90 && normalized !== 180 && normalized !== 270) {
    invalid(`page ${pageIndex + 1} has unsupported intrinsic rotation ${value}; only quarter turns are supported.`);
  }
  return normalized as QuarterTurn;
}

function hasSignature(doc: PDFDocument): boolean {
  const acroForm = doc.catalog.getAcroForm();
  if (acroForm?.getAllFields().some(([field]) => field.getInheritableAttribute(FT)?.toString() === SIG.toString())) {
    return true;
  }
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict)) continue;
    if (object.get(FT)?.toString() === SIG.toString()) return true;
    if (object.get(TYPE)?.toString() === SIG.toString()) return true;
    if (object.has(BYTE_RANGE) && object.has(CONTENTS)) return true;
  }
  return false;
}

function intersectCropAndMedia(page: PDFPage, pageIndex: number): Rect {
  let crop: Rect;
  let media: Rect;
  try {
    crop = page.getCropBox();
    media = page.getMediaBox();
  } catch (error) {
    invalid(`page ${pageIndex + 1} has malformed page boxes: ${error instanceof Error ? error.message : String(error)}`);
  }
  for (const [label, rect] of [['CropBox', crop], ['MediaBox', media]] as const) {
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0) {
      invalid(`page ${pageIndex + 1} has an invalid ${label}.`);
    }
  }
  const x = Math.max(crop.x, media.x);
  const y = Math.max(crop.y, media.y);
  const right = Math.min(crop.x + crop.width, media.x + media.width);
  const top = Math.min(crop.y + crop.height, media.y + media.height);
  if (right <= x || top <= y) invalid(`page ${pageIndex + 1} has no visible CropBox/MediaBox intersection.`);
  return { x, y, width: right - x, height: top - y };
}

function pageUserUnit(page: PDFPage, pageIndex: number): number {
  const raw = page.node.getInheritableAttribute(USER_UNIT);
  if (raw === undefined) return 1;
  const resolved = page.doc.context.lookupMaybe(raw, PDFNumber);
  if (!resolved) invalid(`page ${pageIndex + 1} has an invalid /UserUnit.`);
  const value = resolved.asNumber();
  if (!Number.isFinite(value) || value <= 0 || value > 75_000) {
    invalid(`page ${pageIndex + 1} has an invalid /UserUnit ${value}.`);
  }
  return value;
}

function pageGeometry(page: PDFPage, pageIndex: number): PageGeometry {
  const crop = intersectCropAndMedia(page, pageIndex);
  const intrinsicRotation = quarterTurn(page.getRotation().angle, pageIndex);
  const userUnit = pageUserUnit(page, pageIndex);
  const odd = intrinsicRotation === 90 || intrinsicRotation === 270;
  return {
    crop,
    intrinsicRotation,
    userUnit,
    displayWidth: (odd ? crop.height : crop.width) * userUnit,
    displayHeight: (odd ? crop.width : crop.height) * userUnit,
  };
}

function expandTemplate(template: string, pageIndex: number, pageCount: number, filename: string): string {
  return template.replace(/\{(page|pages|filename)\}/g, (_, token: string) => {
    if (token === 'page') return String(pageIndex + 1);
    if (token === 'pages') return String(pageCount);
    return filename;
  });
}

function rotatedBounds(
  width: number,
  descent: number,
  ascent: number,
  displayRotation: number,
): { minX: number; maxX: number; minY: number; maxY: number } {
  const radians = displayRotation * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const points = [
    [0, -descent],
    [width, -descent],
    [0, ascent],
    [width, ascent],
  ] as const;
  const xs = points.map(([x, y]) => x * cos - y * sin);
  const ys = points.map(([x, y]) => x * sin + y * cos);
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  };
}

function baselineInDisplaySpace(
  placement: TextOverlayPlacement,
  geometry: PageGeometry,
  bounds: ReturnType<typeof rotatedBounds>,
  margin: number,
  pageIndex: number,
): { x: number; y: number } {
  const boxWidth = bounds.maxX - bounds.minX;
  const boxHeight = bounds.maxY - bounds.minY;
  const availableWidth = geometry.displayWidth - margin * 2;
  const availableHeight = geometry.displayHeight - margin * 2;
  if (availableWidth < 0 || availableHeight < 0 || boxWidth > availableWidth + 1e-7 || boxHeight > availableHeight + 1e-7) {
    invalid(`overlay text does not fit inside page ${pageIndex + 1}'s visible CropBox with the requested margin.`);
  }

  const horizontal = placement === 'center' || placement.endsWith('center')
    ? 'center'
    : placement.endsWith('left') ? 'left' : 'right';
  const vertical = placement === 'center'
    ? 'center'
    : placement.startsWith('top') ? 'top' : 'bottom';

  const x = horizontal === 'left'
    ? margin - bounds.minX
    : horizontal === 'right'
      ? geometry.displayWidth - margin - bounds.maxX
      : geometry.displayWidth / 2 - (bounds.minX + bounds.maxX) / 2;
  const y = vertical === 'bottom'
    ? margin - bounds.minY
    : vertical === 'top'
      ? geometry.displayHeight - margin - bounds.maxY
      : geometry.displayHeight / 2 - (bounds.minY + bounds.maxY) / 2;
  return { x, y };
}

function displayPointToPagePoint(geometry: PageGeometry, displayX: number, displayY: number): { x: number; y: number } {
  const x = displayX / geometry.userUnit;
  const y = displayY / geometry.userUnit;
  const { crop, intrinsicRotation } = geometry;
  switch (intrinsicRotation) {
    case 0:
      return { x: crop.x + x, y: crop.y + y };
    case 90:
      return { x: crop.x + crop.width - y, y: crop.y + x };
    case 180:
      return { x: crop.x + crop.width - x, y: crop.y + crop.height - y };
    case 270:
      return { x: crop.x + y, y: crop.y + crop.height - x };
  }
}

function validateSpec(doc: PDFDocument, spec: TextOverlaySpec): {
  pages: number[];
  margin: number;
  displayRotation: number;
} {
  if (!spec || typeof spec !== 'object') invalid('an overlay specification is required.');
  if (!Array.isArray(spec.pages) || spec.pages.length === 0) invalid('select at least one explicit page index.');
  const pages = [...spec.pages];
  const pageCount = doc.getPageCount();
  const seen = new Set<number>();
  for (const pageIndex of pages) {
    if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= pageCount) {
      invalid(`page index ${String(pageIndex)} is out of range for a ${pageCount}-page document.`);
    }
    if (seen.has(pageIndex)) invalid(`page index ${pageIndex} is duplicated.`);
    seen.add(pageIndex);
  }
  if (typeof spec.template !== 'string' || spec.template.trim().length === 0) invalid('template must contain visible text.');
  if (/[\r\n\u0000]/.test(spec.template)) invalid('template must be a single line.');
  const unknownToken = [...spec.template.matchAll(/\{([^{}]+)\}/g)]
    .map((match) => match[1])
    .find((token) => token !== 'page' && token !== 'pages' && token !== 'filename');
  if (unknownToken) invalid(`unknown template token {${unknownToken}}.`);
  if (/[{}]/.test(spec.template.replace(/\{(?:page|pages|filename)\}/g, ''))) {
    invalid('template contains an unmatched or malformed token brace.');
  }
  if (typeof spec.filename !== 'string' || /[\r\n\u0000]/.test(spec.filename)) {
    invalid('filename token value must be a single-line string.');
  }
  if (!PLACEMENTS.has(spec.placement)) invalid(`unknown placement ${String(spec.placement)}.`);
  const fontSize = finite(spec.fontSize, 'fontSize');
  if (fontSize <= 0) invalid('fontSize must be greater than zero.');
  if (!Array.isArray(spec.color) || spec.color.length !== 3 || spec.color.some((component) =>
    typeof component !== 'number' || !Number.isFinite(component) || component < 0 || component > 1
  )) invalid('color must contain three RGB components in the range 0..1.');
  const opacity = finite(spec.opacity, 'opacity');
  if (opacity < 0 || opacity > 1) invalid('opacity must be in the range 0..1.');
  const displayRotation = normalizeDegrees(finite(spec.displayRotation, 'displayRotation'));
  const margin = spec.margin === undefined ? DEFAULT_MARGIN : finite(spec.margin, 'margin');
  if (margin < 0) invalid('margin must be zero or greater.');
  return { pages, margin, displayRotation };
}

async function prepareOverlays(doc: PDFDocument, spec: TextOverlaySpec): Promise<PreparedOverlay[]> {
  const { pages, margin, displayRotation } = validateSpec(doc, spec);
  if (hasSignature(doc)) invalid('signature-bearing PDFs cannot be modified because an overlay would invalidate the signature.');

  // Standard-font encoding and metrics are preflighted in an isolated document,
  // so even a late page failure cannot add a font resource to the target.
  const metricsDoc = await PDFDocument.create();
  const metricsFont = await metricsDoc.embedFont(StandardFonts.Helvetica);
  const ascent = metricsFont.heightAtSize(spec.fontSize, { descender: false });
  const fullHeight = metricsFont.heightAtSize(spec.fontSize, { descender: true });
  const descent = Math.max(0, fullHeight - ascent);
  const prepared: PreparedOverlay[] = [];

  for (const pageIndex of pages) {
    const page = doc.getPage(pageIndex);
    const text = expandTemplate(spec.template, pageIndex, doc.getPageCount(), spec.filename);
    if (text.trim().length === 0 || /[\r\n\u0000-\u001f\u007f]/.test(text)) {
      invalid(`expanded text for page ${pageIndex + 1} must contain printable single-line text.`);
    }
    try {
      metricsFont.encodeText(text);
    } catch (error) {
      invalid(`expanded text for page ${pageIndex + 1} is not representable in WinAnsi: ${error instanceof Error ? error.message : String(error)}`);
    }
    const geometry = pageGeometry(page, pageIndex);
    const width = metricsFont.widthOfTextAtSize(text, spec.fontSize);
    const bounds = rotatedBounds(width, descent, ascent, displayRotation);
    const displayPoint = baselineInDisplaySpace(spec.placement, geometry, bounds, margin, pageIndex);
    const pagePoint = displayPointToPagePoint(geometry, displayPoint.x, displayPoint.y);
    prepared.push({
      page,
      text,
      x: pagePoint.x,
      y: pagePoint.y,
      rawFontSize: spec.fontSize / geometry.userUnit,
      pdfRotation: normalizeDegrees(displayRotation + geometry.intrinsicRotation),
    });
  }
  return prepared;
}

/** Validate the complete batch, then append one text overlay to each selected page. */
export async function addTextOverlay(doc: PDFDocument, spec: TextOverlaySpec): Promise<void> {
  const prepared = await prepareOverlays(doc, spec);
  const font: PDFFont = await doc.embedFont(StandardFonts.Helvetica);
  const color = rgb(spec.color[0], spec.color[1], spec.color[2]);
  for (const overlay of prepared) {
    overlay.page.drawText(overlay.text, {
      x: overlay.x,
      y: overlay.y,
      size: overlay.rawFontSize,
      font,
      color,
      opacity: spec.opacity,
      rotate: degrees(overlay.pdfRotation),
    });
  }
}
