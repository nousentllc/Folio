import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  decodePDFRawStream,
  degrees,
  PDFArray,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFString,
  StandardFonts,
} from 'pdf-lib';
import type { TextOverlayPlacement, TextOverlaySpec } from '../src/shared/models';
import { EngineError } from '../src/main/engine/errors';
import { addTextOverlay } from '../src/main/engine/overlays';
import * as sessions from '../src/main/sessions';

const NUMBER = '[-+]?(?:\\d*\\.\\d+|\\d+\\.?\\d*)';
const TM = new RegExp(`(${NUMBER})\\s+(${NUMBER})\\s+(${NUMBER})\\s+(${NUMBER})\\s+(${NUMBER})\\s+(${NUMBER})\\s+Tm`, 'g');
const TF = new RegExp(`(${NUMBER})\\s+Tf`);

interface Matrix {
  a: number;
  b: number;
  c: number;
  d: number;
  x: number;
  y: number;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function baseSpec(overrides: Partial<TextOverlaySpec> = {}): TextOverlaySpec {
  return {
    pages: [0],
    template: 'Page {page} of {pages} - {filename}',
    filename: 'records.pdf',
    placement: 'top-right',
    fontSize: 18,
    color: [0.2, 0.4, 0.6],
    opacity: 0.65,
    displayRotation: 0,
    margin: 30,
    ...overrides,
  };
}

function effectiveCrop(page: ReturnType<PDFDocument['getPage']>): Rect {
  const crop = page.getCropBox();
  const media = page.getMediaBox();
  const x = Math.max(crop.x, media.x);
  const y = Math.max(crop.y, media.y);
  const right = Math.min(crop.x + crop.width, media.x + media.width);
  const top = Math.min(crop.y + crop.height, media.y + media.height);
  return { x, y, width: right - x, height: top - y };
}

function pageContent(doc: PDFDocument, pageIndex: number): string {
  const contents = doc.getPage(pageIndex).node.Contents();
  if (!contents) return '';
  const streams: PDFRawStream[] = [];
  if (contents instanceof PDFArray) {
    for (let index = 0; index < contents.size(); index++) {
      const stream = doc.context.lookup(contents.get(index));
      if (stream instanceof PDFRawStream) streams.push(stream);
    }
  } else if (contents instanceof PDFRawStream) {
    streams.push(contents);
  }
  return streams
    .map((stream) => new TextDecoder().decode(decodePDFRawStream(stream).decode()))
    .join('\n');
}

function textMatrix(content: string): Matrix {
  const matches = [...content.matchAll(TM)];
  const values = matches.at(-1)?.slice(1).map(Number);
  if (!values || values.length !== 6) throw new Error(`No text matrix found in ${JSON.stringify(content)}`);
  return { a: values[0]!, b: values[1]!, c: values[2]!, d: values[3]!, x: values[4]!, y: values[5]! };
}

function encodedText(content: string): string {
  const hex = [...content.matchAll(/<([0-9A-F]+)>\s+Tj/gi)].at(-1)?.[1];
  if (!hex) throw new Error(`No encoded text found in ${JSON.stringify(content)}`);
  return Buffer.from(hex, 'hex').toString('latin1');
}

function normalizeDegrees(value: number): number {
  return ((value % 360) + 360) % 360;
}

function matrixAngle(matrix: Matrix): number {
  return normalizeDegrees(Math.atan2(matrix.b, matrix.a) * 180 / Math.PI);
}

function pagePointToDisplay(
  crop: Rect,
  intrinsicRotation: number,
  userUnit: number,
  x: number,
  y: number,
): { x: number; y: number } {
  const localX = x - crop.x;
  const localY = y - crop.y;
  switch (normalizeDegrees(intrinsicRotation)) {
    case 0:
      return { x: localX * userUnit, y: localY * userUnit };
    case 90:
      return { x: localY * userUnit, y: (crop.width - localX) * userUnit };
    case 180:
      return { x: (crop.width - localX) * userUnit, y: (crop.height - localY) * userUnit };
    case 270:
      return { x: (crop.height - localY) * userUnit, y: localX * userUnit };
    default:
      throw new Error(`Unexpected rotation ${intrinsicRotation}`);
  }
}

async function fontMetrics(text: string, size: number): Promise<{ width: number; ascent: number; descent: number }> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const ascent = font.heightAtSize(size, { descender: false });
  const fullHeight = font.heightAtSize(size, { descender: true });
  return { width: font.widthOfTextAtSize(text, size), ascent, descent: Math.max(0, fullHeight - ascent) };
}

function rotatedBounds(width: number, ascent: number, descent: number, rotation: number) {
  const radians = rotation * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const points = [[0, -descent], [width, -descent], [0, ascent], [width, ascent]];
  const xs = points.map(([x, y]) => x! * cos - y! * sin);
  const ys = points.map(([x, y]) => x! * sin + y! * cos);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

function expectedBaseline(
  placement: TextOverlayPlacement,
  displayWidth: number,
  displayHeight: number,
  bounds: ReturnType<typeof rotatedBounds>,
  margin: number,
): { x: number; y: number } {
  const horizontal = placement === 'center' || placement.endsWith('center')
    ? 'center'
    : placement.endsWith('left') ? 'left' : 'right';
  const vertical = placement === 'center' ? 'center' : placement.startsWith('top') ? 'top' : 'bottom';
  return {
    x: horizontal === 'left'
      ? margin - bounds.minX
      : horizontal === 'right'
        ? displayWidth - margin - bounds.maxX
        : displayWidth / 2 - (bounds.minX + bounds.maxX) / 2,
    y: vertical === 'bottom'
      ? margin - bounds.minY
      : vertical === 'top'
        ? displayHeight - margin - bounds.maxY
        : displayHeight / 2 - (bounds.minY + bounds.maxY) / 2,
  };
}

async function saved(doc: PDFDocument): Promise<PDFDocument> {
  return PDFDocument.load(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }), { updateMetadata: false });
}

describe('additive text overlays', () => {
  it('expands templates and persists top-right overlays on mixed CropBoxes through all intrinsic quarter turns', async () => {
    const doc = await PDFDocument.create();
    const page0 = doc.addPage([600, 800]);
    page0.setCropBox(30, 40, 520, 700);
    const page1 = doc.addPage([900, 600]);
    page1.setCropBox(20, 30, 700, 500);
    page1.setRotation(degrees(90));
    const page2 = doc.addPage([500, 500]);
    page2.setCropBox(15, 25, 430, 400);
    page2.setRotation(degrees(180));
    const page3 = doc.addPage([640, 860]);
    // Deliberately extends beyond MediaBox; placement uses the visible intersection.
    page3.setCropBox(-20, 50, 700, 760);
    page3.setRotation(degrees(270));

    const spec = baseSpec({ pages: [0, 1, 2, 3] });
    await addTextOverlay(doc, spec);
    const reloaded = await saved(doc);

    for (let pageIndex = 0; pageIndex < 4; pageIndex++) {
      const page = reloaded.getPage(pageIndex);
      const content = pageContent(reloaded, pageIndex);
      const expectedText = `Page ${pageIndex + 1} of 4 - records.pdf`;
      expect(encodedText(content)).toBe(expectedText);

      const crop = effectiveCrop(page);
      const rotation = normalizeDegrees(page.getRotation().angle);
      const odd = rotation === 90 || rotation === 270;
      const metrics = await fontMetrics(expectedText, spec.fontSize);
      const bounds = rotatedBounds(metrics.width, metrics.ascent, metrics.descent, 0);
      const expected = expectedBaseline(
        spec.placement,
        odd ? crop.height : crop.width,
        odd ? crop.width : crop.height,
        bounds,
        spec.margin!,
      );
      const matrix = textMatrix(content);
      const displayed = pagePointToDisplay(crop, rotation, 1, matrix.x, matrix.y);
      expect(displayed.x).toBeCloseTo(expected.x, 3);
      expect(displayed.y).toBeCloseTo(expected.y, 3);
      expect(normalizeDegrees(matrixAngle(matrix) - rotation)).toBeCloseTo(0, 5);
    }
  });

  it('anchors every declared placement in displayed CropBox space', async () => {
    const placements: TextOverlayPlacement[] = [
      'top-left', 'top-center', 'top-right',
      'bottom-left', 'bottom-center', 'bottom-right',
      'center',
    ];
    for (const placement of placements) {
      const doc = await PDFDocument.create();
      const page = doc.addPage([440, 560]);
      page.setCropBox(20, 30, 360, 420);
      const spec = baseSpec({ template: 'Anchor', placement, fontSize: 16, margin: 22 });
      await addTextOverlay(doc, spec);
      const reloaded = await saved(doc);
      const content = pageContent(reloaded, 0);
      const matrix = textMatrix(content);
      const crop = effectiveCrop(reloaded.getPage(0));
      const displayed = pagePointToDisplay(crop, 0, 1, matrix.x, matrix.y);
      const metrics = await fontMetrics('Anchor', spec.fontSize);
      const expected = expectedBaseline(
        placement,
        crop.width,
        crop.height,
        rotatedBounds(metrics.width, metrics.ascent, metrics.descent, 0),
        spec.margin!,
      );
      expect(displayed.x).toBeCloseTo(expected.x, 3);
      expect(displayed.y).toBeCloseTo(expected.y, 3);
    }
  });

  it('keeps requested display rotation centered on an intrinsically rotated page', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([700, 500]);
    page.setCropBox(40, 30, 600, 420);
    page.setRotation(degrees(90));
    const spec = baseSpec({ template: 'CONFIDENTIAL', placement: 'center', displayRotation: -35, fontSize: 34 });
    await addTextOverlay(doc, spec);
    const reloaded = await saved(doc);
    const content = pageContent(reloaded, 0);
    const matrix = textMatrix(content);
    const crop = effectiveCrop(reloaded.getPage(0));
    const displayed = pagePointToDisplay(crop, 90, 1, matrix.x, matrix.y);
    const metrics = await fontMetrics('CONFIDENTIAL', spec.fontSize);
    const displayRotation = normalizeDegrees(spec.displayRotation);
    const bounds = rotatedBounds(metrics.width, metrics.ascent, metrics.descent, displayRotation);
    const expected = expectedBaseline('center', crop.height, crop.width, bounds, spec.margin!);
    expect(displayed.x).toBeCloseTo(expected.x, 3);
    expect(displayed.y).toBeCloseTo(expected.y, 3);
    expect(normalizeDegrees(matrixAngle(matrix) - 90)).toBeCloseTo(displayRotation, 5);
  });

  it('converts point-based size and margin through a valid inherited UserUnit', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([320, 420]);
    page.setCropBox(10, 10, 280, 380);
    // Inherited page attributes may be indirect; the engine resolves either form.
    page.node.set(PDFName.of('UserUnit'), doc.context.register(PDFNumber.of(2)));
    const spec = baseSpec({ template: 'Scaled', placement: 'top-left', fontSize: 20, margin: 40 });
    await addTextOverlay(doc, spec);
    const reloaded = await saved(doc);
    const content = pageContent(reloaded, 0);
    const matrix = textMatrix(content);
    const crop = effectiveCrop(reloaded.getPage(0));
    const displayed = pagePointToDisplay(crop, 0, 2, matrix.x, matrix.y);
    const metrics = await fontMetrics('Scaled', spec.fontSize);
    const expected = expectedBaseline(
      'top-left', crop.width * 2, crop.height * 2,
      rotatedBounds(metrics.width, metrics.ascent, metrics.descent, 0), spec.margin!,
    );
    expect(displayed.x).toBeCloseTo(expected.x, 3);
    expect(displayed.y).toBeCloseTo(expected.y, 3);
    expect(Number(content.match(TF)?.[1])).toBeCloseTo(10, 6);
  });

  it('validates every public spec dimension', async () => {
    const cases: Array<[string, TextOverlaySpec]> = [
      ['empty page list', baseSpec({ pages: [] })],
      ['duplicate page', baseSpec({ pages: [0, 0] })],
      ['fractional page', baseSpec({ pages: [0.5] })],
      ['out-of-range page', baseSpec({ pages: [1] })],
      ['empty template', baseSpec({ template: '  ' })],
      ['multiline template', baseSpec({ template: 'a\nb' })],
      ['unknown token', baseSpec({ template: '{date}' })],
      ['malformed token', baseSpec({ template: 'Page {page' })],
      ['multiline filename', baseSpec({ filename: 'a\nb.pdf' })],
      ['unknown placement', baseSpec({ placement: 'middle' as TextOverlayPlacement })],
      ['zero font size', baseSpec({ fontSize: 0 })],
      ['invalid color', baseSpec({ color: [0, 0, 1.1] })],
      ['invalid opacity', baseSpec({ opacity: -0.1 })],
      ['invalid rotation', baseSpec({ displayRotation: Number.NaN })],
      ['invalid margin', baseSpec({ margin: -1 })],
    ];
    for (const [label, spec] of cases) {
      const doc = await PDFDocument.create();
      doc.addPage([600, 800]);
      await expect(addTextOverlay(doc, spec), label).rejects.toSatisfy(
        (error: unknown) => error instanceof EngineError && error.code === 'INVALID_OP',
      );
      expect(doc.getPage(0).node.Contents()).toBeUndefined();
    }
  });

  it('rejects malformed geometry and UserUnit values without page mutation', async () => {
    const invalidRotation = await PDFDocument.create();
    const rotatedPage = invalidRotation.addPage([600, 800]);
    rotatedPage.node.set(PDFName.of('Rotate'), PDFNumber.of(45));
    await expect(addTextOverlay(invalidRotation, baseSpec())).rejects.toBeInstanceOf(EngineError);
    expect(rotatedPage.node.Contents()).toBeUndefined();

    const invalidUnit = await PDFDocument.create();
    const scaledPage = invalidUnit.addPage([600, 800]);
    scaledPage.node.set(PDFName.of('UserUnit'), PDFNumber.of(0));
    await expect(addTextOverlay(invalidUnit, baseSpec())).rejects.toBeInstanceOf(EngineError);
    expect(scaledPage.node.Contents()).toBeUndefined();

    const disjointCrop = await PDFDocument.create();
    const croppedPage = disjointCrop.addPage([600, 800]);
    croppedPage.setCropBox(700, 900, 100, 100);
    await expect(addTextOverlay(disjointCrop, baseSpec())).rejects.toBeInstanceOf(EngineError);
    expect(croppedPage.node.Contents()).toBeUndefined();
  });

  it('refuses signature-bearing PDFs before adding resources or content', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 800]);
    const signatureField = doc.context.obj({ FT: 'Sig', T: PDFString.of('approval.signature') });
    const signatureRef = doc.context.register(signatureField);
    const acroForm = doc.context.obj({ Fields: [signatureRef] });
    doc.catalog.set(PDFName.of('AcroForm'), doc.context.register(acroForm));
    const objectCount = doc.context.enumerateIndirectObjects().length;

    await expect(addTextOverlay(doc, baseSpec())).rejects.toSatisfy(
      (error: unknown) => error instanceof EngineError && /signature/i.test(error.message),
    );
    expect(page.node.Contents()).toBeUndefined();
    expect(doc.context.enumerateIndirectObjects()).toHaveLength(objectCount);
  });

  it('preflights every page and WinAnsi string so failures cannot partially mutate the target', async () => {
    const lateFitFailure = await PDFDocument.create();
    const first = lateFitFailure.addPage([600, 800]);
    const second = lateFitFailure.addPage([60, 60]);
    const beforeCount = lateFitFailure.context.enumerateIndirectObjects().length;
    await expect(addTextOverlay(lateFitFailure, baseSpec({ pages: [0, 1], template: 'Too wide here' })))
      .rejects.toBeInstanceOf(EngineError);
    expect(first.node.Contents()).toBeUndefined();
    expect(second.node.Contents()).toBeUndefined();
    expect(lateFitFailure.context.enumerateIndirectObjects()).toHaveLength(beforeCount);

    const encodingFailure = await PDFDocument.create();
    const encodedPage = encodingFailure.addPage([600, 800]);
    const encodingCount = encodingFailure.context.enumerateIndirectObjects().length;
    await expect(addTextOverlay(encodingFailure, baseSpec({ template: 'Unsupported \u03a9' })))
      .rejects.toSatisfy((error: unknown) => error instanceof EngineError && /WinAnsi/.test(error.message));
    expect(encodedPage.node.Contents()).toBeUndefined();
    expect(encodingFailure.context.enumerateIndirectObjects()).toHaveLength(encodingCount);
  });
});

describe('overlay session history and persistence', () => {
  let temp: string;

  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), 'folio-overlay-session-'));
    await sessions.setRecoveryDir(path.join(temp, 'recovery'));
  });

  it('applies, undoes, redoes, recovers, and saves an overlay while preserving the source and form tree', async () => {
    const sourcePath = path.join(temp, 'source.pdf');
    const outputPath = path.join(temp, 'decorated.pdf');
    const source = await PDFDocument.create();
    const page = source.addPage([612, 792]);
    const font = await source.embedFont(StandardFonts.Helvetica);
    const field = source.getForm().createTextField('record.name');
    field.setText('Preserved form value');
    field.addToPage(page, { x: 72, y: 640, width: 240, height: 28, font });
    source.getForm().updateFieldAppearances(font);
    const original = await source.save({ useObjectStreams: false, updateFieldAppearances: false });
    await fs.writeFile(sourcePath, original);

    const opened = await sessions.openSession(sourcePath);
    const spec = baseSpec({
      template: 'Recovered overlay {page}/{pages}',
      filename: 'source.pdf',
      placement: 'bottom-center',
      fontSize: 12,
    });
    const applied = await sessions.applyOps(opened.session.id, [{ type: 'addTextOverlay', spec }]);
    expect(applied.canUndo).toBe(true);
    expect(sessions.getFormInfo(opened.session.id).fields).toHaveLength(1);
    expect(encodedText(pageContent(await PDFDocument.load(applied.bytes), 0))).toBe('Recovered overlay 1/1');

    const undone = await sessions.undo(opened.session.id);
    expect(undone.canRedo).toBe(true);
    const undoneContent = pageContent(await PDFDocument.load(undone.bytes), 0);
    expect(undoneContent).not.toContain(Buffer.from('Recovered overlay 1/1', 'latin1').toString('hex').toUpperCase());

    const redone = await sessions.redo(opened.session.id);
    expect(encodedText(pageContent(await PDFDocument.load(redone.bytes), 0))).toBe('Recovered overlay 1/1');
    expect((await sessions.listRecoverable())[0]?.cursor).toBe(1);

    const recovered = await sessions.recoverSession(opened.session.id);
    expect(encodedText(pageContent(await PDFDocument.load(recovered.bytes), 0))).toBe('Recovered overlay 1/1');
    expect(sessions.getFormInfo(opened.session.id).fields[0]?.name).toBe('record.name');

    const savedResult = await sessions.saveSession(opened.session.id, {
      targetPath: outputPath,
      overwrite: false,
      annotations: [],
      formValues: [],
    });
    const savedDoc = await PDFDocument.load(savedResult.bytes);
    expect(encodedText(pageContent(savedDoc, 0))).toBe('Recovered overlay 1/1');
    expect(savedDoc.getForm().getTextField('record.name').getText()).toBe('Preserved form value');
    expect(new Uint8Array(await fs.readFile(sourcePath))).toEqual(original);
    expect(await sessions.listRecoverable()).toEqual([]);
  });
});
