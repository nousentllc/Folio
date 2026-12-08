// Scripted smoke run: drives the real UI, captures screenshots at each stage,
// and exits with a status code. Enabled only via FOLIO_SMOKE_OUT env.
import { app, ipcMain, type BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFRawStream } from 'pdf-lib';
import { loadPdf } from './engine';
import { log } from './logger';
import { PdfRasterDocument } from './jobs/rasterizer';
import { countPdfRevisions } from './security/redaction';

const waiters = new Map<string, () => void>();

export function initSmokeEvents(): void {
  ipcMain.on('smoke:event', (_e, name: string) => {
    log('info', 'smoke.event', { name });
    waiters.get(name)?.();
    waiters.delete(name);
  });
}

function waitEvent(name: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      waiters.delete(name);
      resolve(false);
    }, timeoutMs);
    waiters.set(name, () => {
      clearTimeout(t);
      resolve(true);
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runSmoke(win: BrowserWindow, smokeFile: string, outDir: string): Promise<void> {
  fs.mkdirSync(outDir, { recursive: true });
  win.webContents.on('console-message', (_e, _level, message) => {
    console.log(`[renderer] ${message}`);
  });

  const capture = async (name: string) => {
    await win.webContents.executeJavaScript(`
      new Promise((resolve) => {
        const timeout = setTimeout(resolve, 100);
        requestAnimationFrame(() => requestAnimationFrame(() => {
          clearTimeout(timeout);
          resolve(undefined);
        }));
      })
    `);
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, `${name}.png`), img.toPNG());
    console.log(`[smoke] captured ${name}.png`);
  };
  const send = (id: string, arg?: string) => win.webContents.send('command', { id, arg });

  let failed = false;
  const step = async (label: string, event: string | null, timeout = 15000) => {
    if (event) {
      const okStep = await waitEvent(event, timeout);
      if (!okStep) {
        console.error(`[smoke] TIMEOUT waiting for ${event}`);
        failed = true;
      }
    }
    await sleep(500);
    await capture(label);
  };
  const sendAndStep = async (label: string, event: string, command: string, arg?: string, timeout = 15000) => {
    const pending = waitEvent(event, timeout);
    send(command, arg);
    const okStep = await pending;
    if (!okStep) {
      console.error(`[smoke] TIMEOUT waiting for ${event}`);
      failed = true;
    }
    await sleep(500);
    await capture(label);
  };
  const waitForFormControls = async (expected: 'cleared' | 'reverted', timeoutMs = 15000) => {
    const deadline = Date.now() + timeoutMs;
    let lastSnapshot: Record<string, unknown> | null = null;
    while (Date.now() < deadline && !win.webContents.isDestroyed()) {
      const snapshot = await win.webContents.executeJavaScript(`
        (() => {
          const name = document.querySelector('[name="applicant.name"]');
          const notes = document.querySelector('[name="applicant.notes"]');
          const accepted = document.querySelector('[name="terms.accepted"]');
          const radios = document.querySelectorAll('[name="contact.method"]');
          const state = document.querySelector('[name="address.state"]');
          const interests = document.querySelector('[name="interests"]');
          const record = document.querySelector('[name="record.id"]');
          return {
            present: Boolean(name && notes && accepted && radios.length === 2 && state && interests && record),
            name: name?.value,
            notes: notes?.value,
            accepted: accepted?.checked,
            radios: [...radios].map((radio) => radio.checked),
            state: state?.value,
            interests: interests ? [...interests.selectedOptions].map((option) => option.value) : [],
            record: record?.value,
          };
        })()
      `) as Record<string, unknown>;
      lastSnapshot = snapshot;
      const radios = Array.isArray(snapshot.radios) ? snapshot.radios : [];
      const interests = Array.isArray(snapshot.interests) ? snapshot.interests : [];
      const ready = snapshot.present === true && (expected === 'cleared'
        ? snapshot.name === '' && snapshot.notes === '' && snapshot.accepted === false &&
          radios[0] === false && radios[1] === false && typeof snapshot.state === 'string' &&
          snapshot.state.trim() === '' &&
          interests.length === 0 && snapshot.record === 'FOLIO-0042'
        : snapshot.name === 'Grace Hopper' && snapshot.notes === 'Verified locally in Folio.' &&
          snapshot.accepted === true && radios[0] === false && radios[1] === true &&
          snapshot.state === 'Texas' && interests.length === 1 && interests[0] === 'Operations' &&
          snapshot.record === 'FOLIO-0042');
      if (ready) return true;
      // capturePage forces packaged Chromium to advance the async pdf.js annotation layer.
      await win.webContents.capturePage().catch(() => undefined);
      await sleep(100);
    }
    console.error(`[smoke] visible form snapshot (${expected}): ${JSON.stringify(lastSnapshot)}`);
    return false;
  };
  const sendAndFormStep = async (
    label: string,
    event: string,
    command: string,
    expected: 'cleared' | 'reverted',
  ) => {
    const pending = waitEvent(event, 15000);
    send(command);
    let eventSettled = false;
    void pending.then(() => { eventSettled = true; });
    const eventDeadline = Date.now() + 15000;
    while (!eventSettled && Date.now() < eventDeadline && !win.webContents.isDestroyed()) {
      await win.webContents.capturePage().catch(() => undefined);
      await sleep(100);
    }
    const okEvent = await pending;
    if (!okEvent) {
      console.error(`[smoke] TIMEOUT waiting for ${event}`);
      failed = true;
    }
    const controlsReady = okEvent && await waitForFormControls(expected);
    if (!controlsReady) {
      console.error(`[smoke] TIMEOUT waiting for visibly ${expected} form controls`);
      failed = true;
    }
    await sleep(500);
    await capture(label);
  };
  const openFormsStep = async (label: string, formsPath: string) => {
    const opened = waitEvent('forms-opened', 20000);
    send('smoke-open-forms', formsPath);
    const openedOk = await opened;
    if (!openedOk) {
      console.error('[smoke] TIMEOUT waiting for forms-opened');
      failed = true;
    }
    // Electron can defer overlay work in an otherwise-idle smoke window.
    // Probe the real controls and request frames until the viewer is usable.
    let controlsReady = false;
    for (let attempt = 0; attempt < 80 && !controlsReady; attempt += 1) {
      controlsReady = await win.webContents.executeJavaScript(`
        !document.querySelector('.conversion-center') &&
        Boolean(document.querySelector('[name="applicant.name"]')) &&
        Boolean(document.querySelector('[name="terms.accepted"]')) &&
        document.querySelectorAll('[name="contact.method"]').length === 2 &&
        Boolean(document.querySelector('[name="address.state"]')) &&
        Boolean(document.querySelector('[name="interests"]'))
      `) as boolean;
      if (!controlsReady) {
        await win.webContents.capturePage();
        await sleep(100);
      }
    }
    if (!controlsReady) {
      console.error('[smoke] TIMEOUT waiting for usable form controls');
      failed = true;
    }
    await sleep(500);
    await capture(label);
  };

  try {
    await step('01-start', 'app-ready', 20000);
    send('open-path', smokeFile);
    await step('02-document', 'page-rendered', 20000);
    send('smoke-search');
    await step('03-search', 'search-advanced-done');
    send('smoke-annotate');
    await step('04-annotate', 'annotated');
    const noteGuarded = waitEvent('note-command-guarded', 5000);
    send('smoke-note-command-guard');
    if (!await noteGuarded) {
      console.error('[smoke] note editor was not preserved across command dispatch');
      failed = true;
    }

    // Full pipeline: rotate page 1 (engine op) + save with the annotation,
    // then verify the file on disk actually contains both edits.
    const savedPath = path.join(outDir, 'edited.pdf');
    send('smoke-save', savedPath);
    await step('05-saved', 'saved');
    try {
      const doc = await loadPdf(new Uint8Array(fs.readFileSync(savedPath)));
      const rotation = doc.getPage(0).getRotation().angle;
      const annots = doc.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
      const annotCount = annots ? annots.size() : 0;
      const okSave = doc.getPageCount() === 12 && rotation === 90 && annotCount === 1;
      console.log(`[smoke] saved-file check: pages=${doc.getPageCount()} rotation=${rotation} annots=${annotCount} → ${okSave ? 'OK' : 'MISMATCH'}`);
      if (!okSave) failed = true;
    } catch (e) {
      console.error('[smoke] saved-file check FAILED to load', e);
      failed = true;
    }

    send('organizer');
    await step('06-organizer', 'organizer-rendered');
    send('palette');
    await sleep(600);
    await capture('07-palette');
    send('palette');
    send('conversion-center');
    await sleep(600);
    await capture('08-conversion-center');

    const searchablePath = path.join(outDir, 'searchable.pdf');
    const scannedPath = path.join(path.dirname(smokeFile), 'scanned.pdf');
    send('smoke-phase2', JSON.stringify({ inputPath: scannedPath, outputPath: searchablePath }));
    await step('09-ocr-complete', 'phase2-complete', 45000);
    try {
      const searchable = await PdfRasterDocument.open(searchablePath);
      const text = (await searchable.extractPage(0)).text;
      await searchable.close();
      const okOcr = /FOLIO/i.test(text) && /PARCEL/i.test(text);
      console.log(`[smoke] OCR saved-file check: text=${JSON.stringify(text.slice(0, 100))} → ${okOcr ? 'OK' : 'MISMATCH'}`);
      if (!okOcr) failed = true;
    } catch (e) {
      console.error('[smoke] OCR saved-file check FAILED', e);
      failed = true;
    }

    send('smoke-ocr-review');
    await step('10-ocr-review', 'ocr-crop-ready', 20000);
    const correctedPath = path.join(outDir, 'corrected.pdf');
    send('smoke-ocr-correct', correctedPath);
    await step('11-ocr-corrected', 'ocr-correction-complete', 20000);
    try {
      const corrected = await PdfRasterDocument.open(correctedPath);
      const text = (await corrected.extractPage(0)).text;
      await corrected.close();
      const okCorrection = /RECTIFIED/i.test(text) && !/PARCEL/i.test(text);
      console.log(`[smoke] OCR correction check: text=${JSON.stringify(text.slice(0, 100))} → ${okCorrection ? 'OK' : 'MISMATCH'}`);
      if (!okCorrection) failed = true;
    } catch (e) {
      console.error('[smoke] OCR correction check FAILED', e);
      failed = true;
    }

    const formsPath = path.join(path.dirname(smokeFile), 'forms.pdf');
    await openFormsStep('12-forms', formsPath);
    await sendAndStep('13-forms-filled', 'forms-filled', 'smoke-forms-fill', undefined, 15000);
    const completedFormPath = path.join(outDir, 'forms-completed.pdf');
    await sendAndStep('14-forms-saved', 'forms-save-complete', 'smoke-forms-save', completedFormPath, 20000);
    try {
      const completed = await loadPdf(new Uint8Array(fs.readFileSync(completedFormPath)));
      const form = completed.getForm();
      const okForm = form.getTextField('applicant.name').getText() === 'Grace Hopper' &&
        form.getTextField('applicant.notes').getText() === 'Verified locally in Folio.' &&
        form.getCheckBox('terms.accepted').isChecked() &&
        form.getRadioGroup('contact.method').getSelected() === 'Phone' &&
        form.getDropdown('address.state').getSelected().includes('Texas') &&
        form.getOptionList('interests').getSelected().includes('Operations') &&
        form.getTextField('record.id').isReadOnly() && form.getFields().length === 8;
      console.log(`[smoke] AcroForm saved-file check: fields=${form.getFields().length} name=${JSON.stringify(form.getTextField('applicant.name').getText())} → ${okForm ? 'OK' : 'MISMATCH'}`);
      if (!okForm) failed = true;
    } catch (e) {
      console.error('[smoke] AcroForm saved-file check FAILED', e);
      failed = true;
    }
    await sendAndStep('15-forms-reopened', 'forms-reopened', 'smoke-forms-reopen', completedFormPath, 20000);

    // First require authoritative state/journal completion, then independently wait for the
    // async pdf.js annotation layer to show the same values before accepting each screenshot.
    await sendAndFormStep('16-forms-cleared', 'forms-cleared', 'smoke-forms-clear', 'cleared');
    await sendAndFormStep('17-forms-reverted', 'forms-reverted', 'smoke-forms-revert', 'reverted');

    const flattenableFormsPath = path.join(path.dirname(smokeFile), 'forms-flattenable.pdf');
    const flattenableSourceBefore = fs.readFileSync(flattenableFormsPath);
    await openFormsStep('18-flattenable-form', flattenableFormsPath);
    const flattenFillPending = waitEvent('forms-filled', 15000);
    send('smoke-forms-fill');
    if (!await flattenFillPending) {
      console.error('[smoke] TIMEOUT waiting for forms-filled before flattening');
      failed = true;
    }
    const flattenedFormPath = path.join(outDir, 'forms-flattened.pdf');
    await sendAndStep('19-forms-flattened', 'forms-flattened', 'smoke-forms-flatten', flattenedFormPath, 20000);
    try {
      const sourceUnchanged = flattenableSourceBefore.equals(fs.readFileSync(flattenableFormsPath));
      const flattened = await loadPdf(new Uint8Array(fs.readFileSync(flattenedFormPath)));
      const hasAcroForm = flattened.catalog.AcroForm() !== undefined;
      let widgetCount = 0;
      for (const page of flattened.getPages()) {
        const annotations = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
        if (!annotations) continue;
        for (let index = 0; index < annotations.size(); index++) {
          const annotation = annotations.lookup(index, PDFDict);
          if (annotation.get(PDFName.of('Subtype'))?.toString() === '/Widget') widgetCount += 1;
        }
      }
      const appearanceText: string[] = [];
      for (const page of flattened.getPages()) {
        const xObjects = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
        if (!xObjects) continue;
        for (const key of xObjects.keys()) {
          const stream = xObjects.lookup(key);
          if (!(stream instanceof PDFRawStream)) continue;
          const content = new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode());
          for (const match of content.matchAll(/<([0-9A-F]+)>\s+Tj/gi)) {
            appearanceText.push(Buffer.from(match[1]!, 'hex').toString('latin1'));
          }
        }
      }
      const text = appearanceText.join(' ');
      const okFlatten = sourceUnchanged && !hasAcroForm && widgetCount === 0 &&
        /Grace Hopper/i.test(text) && /Verified locally in Folio/i.test(text) && /Texas/i.test(text) && /Operations/i.test(text);
      console.log(`[smoke] flattened-form check: sourceUnchanged=${sourceUnchanged} acroForm=${hasAcroForm} widgets=${widgetCount} appearances=${JSON.stringify(text.slice(0, 180))} → ${okFlatten ? 'OK' : 'MISMATCH'}`);
      if (!okFlatten) failed = true;
    } catch (e) {
      console.error('[smoke] flattened-form check FAILED', e);
      failed = true;
    }

    await sendAndStep('20-page-overlay-dialog', 'page-overlay-opened', 'smoke-open-page-overlay', smokeFile, 20000);
    const decoratedPath = path.join(outDir, 'decorated.pdf');
    const overlaySourceBefore = fs.readFileSync(smokeFile);
    await sendAndStep(
      '21-page-overlay-rotated',
      'page-overlay-saved',
      'smoke-add-page-overlay',
      JSON.stringify({ outputPath: decoratedPath }),
      25000,
    );
    try {
      const sourceDoc = await loadPdf(new Uint8Array(overlaySourceBefore));
      const decorated = await loadPdf(new Uint8Array(fs.readFileSync(decoratedPath)));
      const sourceUnchanged = overlaySourceBefore.equals(fs.readFileSync(smokeFile));
      const boxesMatch = decorated.getPages().every((page, index) => {
        const sourcePage = sourceDoc.getPage(index);
        const values = (candidate: typeof page) => {
          const media = candidate.getMediaBox();
          const crop = candidate.getCropBox();
          return [media.x, media.y, media.width, media.height, crop.x, crop.y, crop.width, crop.height];
        };
        return values(page).every((value, offset) => value === values(sourcePage)[offset]);
      });
      const raster = await PdfRasterDocument.open(decoratedPath);
      const selectedTexts = await Promise.all([0, 5, 8].map(async (pageIndex) => (await raster.extractPage(pageIndex)).text));
      const unselectedText = (await raster.extractPage(1)).text;
      await raster.close();
      const labelsPresent = selectedTexts.every((text) => /FOLIO REVIEW/i.test(text));
      const unselectedClean = !/FOLIO REVIEW/i.test(unselectedText);
      const okOverlay = sourceUnchanged && decorated.getPageCount() === 12 &&
        decorated.getPage(8).getRotation().angle === 90 && boxesMatch && labelsPresent && unselectedClean;
      console.log(`[smoke] page-overlay check: sourceUnchanged=${sourceUnchanged} pages=${decorated.getPageCount()} rotation9=${decorated.getPage(8).getRotation().angle} boxes=${boxesMatch} selected=${labelsPresent} unselected=${unselectedClean} → ${okOverlay ? 'OK' : 'MISMATCH'}`);
      if (!okOverlay) failed = true;
    } catch (e) {
      console.error('[smoke] page-overlay check FAILED', e);
      failed = true;
    }

    const redactionSourceBefore = fs.readFileSync(decoratedPath);
    await sendAndStep('22-redaction-marked', 'redaction-marked', 'smoke-redaction-mark', undefined, 20000);
    await sendAndStep('23-redaction-confirmation', 'redaction-confirmed-ui', 'smoke-redaction-confirm', undefined, 15000);
    const redactedPath = path.join(outDir, 'secure-redacted.pdf');
    await sendAndStep('24-redaction-report', 'redaction-exported', 'smoke-redaction-export', redactedPath, 90000);
    try {
      const outputBytes = new Uint8Array(fs.readFileSync(redactedPath));
      const redacted = await loadPdf(outputBytes);
      const sourceUnchanged = redactionSourceBefore.equals(fs.readFileSync(decoratedPath));
      const noInfo = redacted.context.trailerInfo.Info === undefined && redacted.context.trailerInfo.ID === undefined;
      const noCatalogPayloads = ['Metadata', 'Names', 'OpenAction', 'AcroForm'].every((key) => !redacted.catalog.has(PDFName.of(key)));
      const noAnnotations = redacted.getPages().every((page) => !page.node.has(PDFName.of('Annots')));
      const raster = await PdfRasterDocument.open(redactedPath);
      const extracted = await Promise.all(Array.from({ length: raster.pageCount }, (_, pageIndex) => raster.extractPage(pageIndex)));
      const zeroText = extracted.every((page) => page.text.trim().length === 0);
      await raster.close();
      const sourceRaster = await PdfRasterDocument.open(decoratedPath);
      const planned = await sourceRaster.renderRedactedPage(8, {
        dpi: 144,
        regions: [{ x: 48, y: 700, width: 210, height: 58 }],
      });
      await sourceRaster.close();
      const outputRaster = await PdfRasterDocument.open(redactedPath);
      const black = await outputRaster.verifyBlackPixelBounds(8, {
        dpi: 144,
        pixelWidth: planned.pixelWidth,
        pixelHeight: planned.pixelHeight,
        bounds: planned.burnedBounds,
        edgeTolerance: 2,
        maxBlackChannel: 8,
      });
      await outputRaster.close();
      const raw = Buffer.from(outputBytes).toString('latin1');
      const freshRevision = countPdfRevisions(outputBytes) === 1 && !/\/Prev\b/.test(raw) && (raw.match(/%%EOF/g) ?? []).length === 1;
      const okRedaction = sourceUnchanged && redacted.getPageCount() === 12 && noInfo && noCatalogPayloads &&
        noAnnotations && zeroText && black && freshRevision;
      console.log(`[smoke] secure-redaction check: sourceUnchanged=${sourceUnchanged} pages=${redacted.getPageCount()} noInfo=${noInfo} noCatalogPayloads=${noCatalogPayloads} noAnnots=${noAnnotations} zeroText=${zeroText} black=${black} freshRevision=${freshRevision} → ${okRedaction ? 'OK' : 'MISMATCH'}`);
      if (!okRedaction) failed = true;
    } catch (e) {
      console.error('[smoke] secure-redaction check FAILED', e);
      failed = true;
    }
    await sendAndStep('25-redacted-reopened', 'redaction-reopened', 'smoke-redaction-reopen', redactedPath, 30000);
  } catch (e) {
    console.error('[smoke] error', e);
    failed = true;
    await capture('99-error').catch(() => undefined);
  }
  console.log(failed ? '[smoke] FAILED' : '[smoke] OK');
  app.exit(failed ? 2 : 0);
}
