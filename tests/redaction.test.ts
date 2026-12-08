import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import {
  decodePDFRawStream,
  degrees,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFString,
  StandardFonts,
  rgb,
} from 'pdf-lib';
import type { RedactionMark, SecureRedactionDpi } from '../src/shared/models';
import { EngineError } from '../src/main/engine';
import {
  countPdfRevisions,
  writeSecureRedactedCopy,
} from '../src/main/security/redaction';
import { PdfRasterDocument } from '../src/main/jobs/rasterizer';
import * as sessions from '../src/main/sessions';
import { makePdf } from './helpers';

let temp: string;

beforeEach(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'folio-redaction-test-'));
  await sessions.setRecoveryDir(path.join(temp, 'recovery'));
});

async function makeHostilePdf(): Promise<Uint8Array> {
  const secret = 'ZXQ-FOLIO-SECRET-764219';
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([300, 220]);

  page.drawText('Public record retained as pixels', { x: 35, y: 190, size: 11, font });
  page.drawRectangle({ x: 35, y: 145, width: 180, height: 35, color: rgb(0.9, 0, 0.7) });
  page.drawText(secret, { x: 42, y: 155, size: 11, font, color: rgb(1, 1, 1) });

  const imageCanvas = createCanvas(90, 42);
  const imageContext = imageCanvas.getContext('2d');
  imageContext.fillStyle = '#ffe35c';
  imageContext.fillRect(0, 0, imageCanvas.width, imageCanvas.height);
  imageContext.fillStyle = '#151515';
  imageContext.font = '12px Arial';
  imageContext.fillText('SECRET IMAGE', 4, 25);
  const image = await doc.embedPng(await imageCanvas.encode('png'));
  page.drawImage(image, { x: 35, y: 85, width: 90, height: 42 });

  const form = doc.getForm();
  const field = form.createTextField('private.case.number');
  field.setText('FORM-SECRET-991');
  field.addToPage(page, { x: 150, y: 90, width: 110, height: 22, font });
  form.updateFieldAppearances(font);

  const action = doc.context.obj({
    Type: PDFName.of('Action'),
    S: PDFName.of('JavaScript'),
    JS: PDFString.of("app.alert('ACTION-SECRET-552')"),
  });
  const actionRef = doc.context.register(action);
  doc.catalog.set(PDFName.of('OpenAction'), actionRef);
  page.node.set(PDFName.of('AA'), doc.context.obj({ O: actionRef }));

  const note = doc.context.obj({
    Type: PDFName.of('Annot'),
    Subtype: PDFName.of('Text'),
    Rect: [230, 150, 250, 170],
    Contents: PDFString.of('ANNOTATION-SECRET-337'),
    A: actionRef,
  });
  page.node.addAnnot(doc.context.register(note));

  doc.setTitle('METADATA-SECRET-TITLE');
  doc.setAuthor('METADATA-SECRET-AUTHOR');
  const xmp = doc.context.flateStream(
    new TextEncoder().encode('<x:xmpmeta>METADATA-XMP-SECRET-448</x:xmpmeta>'),
    { Type: PDFName.of('Metadata'), Subtype: PDFName.of('XML') },
  );
  const xmpRef = doc.context.register(xmp);
  doc.catalog.set(PDFName.of('Metadata'), xmpRef);
  page.node.set(PDFName.of('Metadata'), xmpRef);
  doc.catalog.set(PDFName.of('PieceInfo'), doc.context.obj({
    PrivateData: PDFString.of('PIECEINFO-SECRET-773'),
  }));
  await doc.attach(new TextEncoder().encode('ATTACHMENT-SECRET-884'), 'private-record.txt', {
    mimeType: 'text/plain',
    description: 'Sensitive embedded file',
  });

  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

async function makeQuarterTurnPdf(): Promise<{ bytes: Uint8Array; marks: RedactionMark[] }> {
  const doc = await PDFDocument.create();
  const marks: RedactionMark[] = [];
  for (const [pageIndex, rotation] of [0, 90, 180, 270].entries()) {
    const page = doc.addPage([200, 160]);
    page.setCropBox(20, 30, 120, 80);
    page.setRotation(degrees(rotation));
    page.node.set(PDFName.of('UserUnit'), PDFNumber.of(2));
    page.drawRectangle({ x: 20, y: 30, width: 120, height: 80, color: rgb(0.95, 0.1, 0.65) });
    marks.push({ id: `full-page-${rotation}`, pageIndex, rect: { x: 20, y: 30, w: 120, h: 80 } });
  }
  return {
    bytes: await doc.save({ useObjectStreams: false }),
    marks,
  };
}

async function renderedPixels(
  pdfPath: string,
  pageIndex: number,
  dpi = 72,
): Promise<{ width: number; height: number; pixels: Uint8ClampedArray }> {
  const outputPath = path.join(temp, `render-${pageIndex}-${dpi}-${Math.random().toString(16).slice(2)}.png`);
  const document = await PdfRasterDocument.open(pdfPath);
  const rendered = await document.renderPage(pageIndex, { dpi, format: 'png', outputPath });
  await document.close();
  const image = await loadImage(await fs.readFile(outputPath));
  const canvas = createCanvas(rendered.width, rendered.height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  return {
    width: rendered.width,
    height: rendered.height,
    pixels: context.getImageData(0, 0, rendered.width, rendered.height).data,
  };
}

function blackRatio(
  image: { width: number; height: number; pixels: Uint8ClampedArray },
  bounds: { left: number; top: number; right: number; bottom: number } = {
    left: 0,
    top: 0,
    right: image.width,
    bottom: image.height,
  },
): number {
  let black = 0;
  let total = 0;
  for (let y = bounds.top; y < bounds.bottom; y++) {
    for (let x = bounds.left; x < bounds.right; x++) {
      const offset = (y * image.width + x) * 4;
      if (image.pixels[offset]! < 8 && image.pixels[offset + 1]! < 8 && image.pixels[offset + 2]! < 8) black++;
      total++;
    }
  }
  return total === 0 ? 0 : black / total;
}

function decodedStreamText(doc: PDFDocument): string {
  const parts: string[] = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    parts.push(Buffer.from(decodePDFRawStream(object).decode()).toString('latin1'));
  }
  return parts.join('\n');
}

function expectInvalid(promise: Promise<unknown>): Promise<void> {
  return expect(promise).rejects.toSatisfy(
    (error: unknown) => error instanceof EngineError && error.code === 'INVALID_OP',
  );
}

describe('secure rasterized redaction', () => {
  it('writes a separate verified image-only copy and removes every active or private PDF structure', async () => {
    const input = await makeHostilePdf();
    const original = new Uint8Array(input);
    const hostile = await PDFDocument.load(input, { updateMetadata: false });
    expect(hostile.getTitle()).toBe('METADATA-SECRET-TITLE');
    for (const key of ['Metadata', 'PieceInfo', 'Names', 'OpenAction', 'AcroForm']) {
      expect(hostile.catalog.has(PDFName.of(key)), `hostile ${key}`).toBe(true);
    }
    expect(hostile.getPage(0).node.has(PDFName.of('Annots'))).toBe(true);
    expect(decodedStreamText(hostile)).toContain('METADATA-XMP-SECRET-448');
    expect(decodedStreamText(hostile)).toContain('ATTACHMENT-SECRET-884');
    const targetPath = path.join(temp, 'secure-redacted.pdf');
    const result = await writeSecureRedactedCopy(input, targetPath, [{
      id: 'visible-secret',
      pageIndex: 0,
      rect: { x: 35, y: 145, w: 180, h: 35 },
    }], 144);

    expect(input).toEqual(original);
    expect(result.path).toBe(path.resolve(targetPath));
    expect(result.report).toMatchObject({ pageCount: 1, redactionCount: 1, dpi: 144 });
    expect(Object.values(result.report.verification).every(Boolean)).toBe(true);
    expect(result.report.outputBytes).toBe((await fs.stat(targetPath)).size);

    const outputBytes = new Uint8Array(await fs.readFile(targetPath));
    expect(countPdfRevisions(outputBytes)).toBe(1);
    const serialized = Buffer.from(outputBytes).toString('latin1');
    expect((serialized.match(/%%EOF/g) ?? [])).toHaveLength(1);
    expect(serialized).not.toMatch(/\/Prev\b/);
    expect(serialized.slice(serialized.lastIndexOf('%%EOF') + 5).trim()).toBe('');

    const output = await PDFDocument.load(outputBytes, { updateMetadata: false });
    expect(output.context.trailerInfo.Info).toBeUndefined();
    expect(output.context.trailerInfo.ID).toBeUndefined();
    for (const key of ['Metadata', 'PieceInfo', 'Names', 'OpenAction', 'AcroForm']) {
      expect(output.catalog.has(PDFName.of(key)), key).toBe(false);
    }
    expect(output.getPage(0).node.has(PDFName.of('Annots'))).toBe(false);
    const forbiddenKeys = ['A', 'AA', 'JS', 'JavaScript', 'EmbeddedFiles', 'AF', 'EF', 'Launch', 'URI', 'SubmitForm'];
    for (const [, object] of output.context.enumerateIndirectObjects()) {
      const dict = object instanceof PDFDict ? object : object instanceof PDFRawStream ? object.dict : null;
      if (!dict) continue;
      for (const key of forbiddenKeys) expect(dict.has(PDFName.of(key)), key).toBe(false);
      expect(dict.get(PDFName.of('Type'))?.toString()).not.toBe('/Annot');
      expect(dict.get(PDFName.of('Subtype'))?.toString()).not.toBe('/Widget');
    }
    const forbiddenSentinels = [
      'ZXQ-FOLIO-SECRET-764219',
      'FORM-SECRET-991',
      'ACTION-SECRET-552',
      'ANNOTATION-SECRET-337',
      'METADATA-SECRET',
      'PIECEINFO-SECRET-773',
      'ATTACHMENT-SECRET-884',
    ];
    const decoded = decodedStreamText(output);
    for (const sentinel of forbiddenSentinels) {
      expect(serialized, sentinel).not.toContain(sentinel);
      expect(decoded, sentinel).not.toContain(sentinel);
    }

    const textDocument = await PdfRasterDocument.open(targetPath);
    expect((await textDocument.extractPage(0)).text).toBe('');
    await textDocument.close();
    const pixels = await renderedPixels(targetPath, 0);
    expect(blackRatio(pixels, { left: 55, top: 48, right: 195, bottom: 68 })).toBeGreaterThan(0.995);
  }, 30_000);

  it('preserves displayed page dimensions while burning offset CropBoxes through every quarter turn and UserUnit', async () => {
    const fixture = await makeQuarterTurnPdf();
    const targetPath = path.join(temp, 'quarter-turns.pdf');
    const result = await writeSecureRedactedCopy(fixture.bytes, targetPath, fixture.marks, 144);
    expect(Object.values(result.report.verification).every(Boolean)).toBe(true);

    const output = await PDFDocument.load(await fs.readFile(targetPath), { updateMetadata: false });
    expect(output.getPages().map((page) => [page.getWidth(), page.getHeight()])).toEqual([
      [240, 160],
      [160, 240],
      [240, 160],
      [160, 240],
    ]);
    expect(output.getPages().map((page) => page.getRotation().angle)).toEqual([0, 0, 0, 0]);
    for (let pageIndex = 0; pageIndex < 4; pageIndex++) {
      expect(blackRatio(await renderedPixels(targetPath, pageIndex))).toBeGreaterThan(0.995);
    }
  }, 30_000);

  it('accepts a tiny positive mark and irreversibly burns at least one output pixel', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([100, 100]);
    const targetPath = path.join(temp, 'tiny-mark.pdf');
    await writeSecureRedactedCopy(
      await doc.save({ useObjectStreams: false }),
      targetPath,
      [{ id: 'tiny', pageIndex: 0, rect: { x: 50, y: 50, w: 0.001, h: 0.001 } }],
      144,
    );
    expect(blackRatio(await renderedPixels(targetPath, 0, 144))).toBeGreaterThan(0);
  }, 20_000);

  it('rejects malformed, duplicate, out-of-range, outside-page, and unsupported-resolution requests without output', async () => {
    const source = await makePdf(1, 'Invalid redaction');
    const cases: Array<[string, RedactionMark[], SecureRedactionDpi]> = [
      ['empty', [], 144],
      ['duplicate', [
        { id: 'same', pageIndex: 0, rect: { x: 10, y: 10, w: 20, h: 20 } },
        { id: 'same', pageIndex: 0, rect: { x: 40, y: 40, w: 20, h: 20 } },
      ], 144],
      ['out-of-range', [{ id: 'bad-page', pageIndex: 1, rect: { x: 10, y: 10, w: 20, h: 20 } }], 144],
      ['zero-width', [{ id: 'zero', pageIndex: 0, rect: { x: 10, y: 10, w: 0, h: 20 } }], 144],
      ['non-finite', [{ id: 'nan', pageIndex: 0, rect: { x: Number.NaN, y: 10, w: 20, h: 20 } }], 144],
      ['outside-page', [{ id: 'outside', pageIndex: 0, rect: { x: 900, y: 900, w: 20, h: 20 } }], 144],
      ['unsupported-dpi', [{ id: 'dpi', pageIndex: 0, rect: { x: 10, y: 10, w: 20, h: 20 } }], 72 as SecureRedactionDpi],
    ];
    for (const [label, marks, dpi] of cases) {
      const targetPath = path.join(temp, `${label}.pdf`);
      await expectInvalid(writeSecureRedactedCopy(source, targetPath, marks, dpi));
      await expect(fs.stat(targetPath)).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect((await fs.readdir(temp)).some((name) => name.endsWith('.redaction-stage'))).toBe(false);
  }, 30_000);

  it('does not replace an existing target and removes its private staging file', async () => {
    const source = await makePdf(1, 'Existing target');
    const targetPath = path.join(temp, 'existing.pdf');
    const existing = new TextEncoder().encode('keep-existing-output');
    await fs.writeFile(targetPath, existing);

    await expect(writeSecureRedactedCopy(source, targetPath, [{
      id: 'mark', pageIndex: 0, rect: { x: 30, y: 580, w: 250, h: 80 },
    }], 144)).rejects.toSatisfy(
      (error: unknown) => error instanceof EngineError && error.code === 'OUTPUT_EXISTS',
    );
    expect(new Uint8Array(await fs.readFile(targetPath))).toEqual(existing);
    expect((await fs.readdir(temp)).some((name) => name.endsWith('.redaction-stage'))).toBe(false);
  }, 20_000);

  it('exports the session snapshot without advancing or clearing pending redaction recovery state', async () => {
    const sourcePath = path.join(temp, 'session-source.pdf');
    const targetPath = path.join(temp, 'session-redacted.pdf');
    const original = await makePdf(1, 'Session redaction');
    await fs.writeFile(sourcePath, original);
    const opened = await sessions.openSession(sourcePath);
    const marks: RedactionMark[] = [{
      id: 'session-mark', pageIndex: 0, rect: { x: 30, y: 580, w: 280, h: 90 },
    }];
    await sessions.journalRedactions(opened.session.id, marks);

    const result = await sessions.secureRedactedCopy(opened.session.id, {
      targetPath,
      redactions: marks,
      dpi: 144,
      annotations: [{
        kind: 'note', pageIndex: 0, x: 100, y: 500,
        contents: 'This live annotation must be flattened away', color: [1, 0.8, 0], author: 'Tester',
      }],
      formValues: [],
    });
    expect(Object.values(result.report.verification).every(Boolean)).toBe(true);
    expect(new Uint8Array(await fs.readFile(sourcePath))).toEqual(original);
    expect((await sessions.listRecoverable())[0]?.redactions).toEqual(marks);
    expect((await sessions.recoverSession(opened.session.id)).redactions).toEqual(marks);
    expect((await PDFDocument.load(await fs.readFile(targetPath))).getPage(0).node.has(PDFName.of('Annots'))).toBe(false);
  }, 30_000);

  it('refuses a source alias before writing and leaves the original bytes unchanged', async () => {
    const realDirectory = path.join(temp, 'real');
    const aliasDirectory = path.join(temp, 'alias');
    await fs.mkdir(realDirectory);
    await fs.symlink(realDirectory, aliasDirectory, process.platform === 'win32' ? 'junction' : 'dir');
    const sourcePath = path.join(realDirectory, 'source.pdf');
    const original = await makePdf(1, 'Redaction alias');
    await fs.writeFile(sourcePath, original);
    const opened = await sessions.openSession(sourcePath);

    await expect(sessions.secureRedactedCopy(opened.session.id, {
      targetPath: path.join(aliasDirectory, 'source.pdf'),
      redactions: [{ id: 'alias', pageIndex: 0, rect: { x: 30, y: 580, w: 250, h: 80 } }],
      dpi: 144,
      annotations: [],
      formValues: [],
    })).rejects.toSatisfy(
      (error: unknown) => error instanceof EngineError && error.code === 'INVALID_OP',
    );
    expect(new Uint8Array(await fs.readFile(sourcePath))).toEqual(original);
  });
});
