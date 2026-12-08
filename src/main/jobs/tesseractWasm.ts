import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createWorker, OEM, PSM, type Worker } from 'tesseract.js';
import engData from '@tesseract.js-data/eng';
import osdData from '@tesseract.js-data/osd';
import type { EngineCapability } from '../../shared/models';
import { EngineError } from '../engine/errors';
import { estimateDeskewDegrees } from './preprocess';
import { parseTsvWords, type OcrSourceWord } from './ocrWords';

interface BundledPaths {
  workerPath: string;
  corePath: string;
  engPath: string;
  osdPath: string;
  packagePath: string;
}

export interface BundledOcrResult {
  stats: { words: number; meanConfidence?: number; lowConfidenceWords: number };
  words: OcrSourceWord[];
  appliedRotationDegrees: number;
  warnings: string[];
  orientationDegrees?: number;
  orientationConfidence?: number;
  deskewDegrees?: number;
}

function unpacked(candidate: string): string {
  if (!candidate.includes('app.asar')) return candidate;
  const replacement = candidate.replace('app.asar', 'app.asar.unpacked');
  return fsSync.existsSync(replacement) ? replacement : candidate;
}

function bundledPaths(): BundledPaths {
  const tesseractEntry = unpacked(require.resolve('tesseract.js'));
  const tesseractRoot = path.join(path.dirname(tesseractEntry), '..');
  const packagedCore = path.join(tesseractRoot, 'node_modules', 'tesseract.js-core');
  const corePath = fsSync.existsSync(packagedCore)
    ? packagedCore
    : path.dirname(unpacked(require.resolve('tesseract.js-core')));
  return {
    workerPath: path.join(path.dirname(tesseractEntry), 'worker-script', 'node', 'index.js'),
    corePath,
    engPath: unpacked(engData.langPath),
    osdPath: unpacked(osdData.langPath),
    packagePath: path.join(tesseractRoot, 'package.json'),
  };
}

async function packageVersion(packagePath: string): Promise<string | undefined> {
  try {
    const parsed = JSON.parse(await fs.readFile(packagePath, 'utf8')) as { version?: string };
    return parsed.version;
  } catch {
    return undefined;
  }
}

export async function probeBundledTesseract(): Promise<EngineCapability> {
  try {
    const paths = bundledPaths();
    await Promise.all([
      fs.access(paths.workerPath),
      fs.access(path.join(paths.corePath, 'tesseract-core-lstm.wasm.js')),
      fs.access(path.join(paths.engPath, 'eng.traineddata.gz')),
      fs.access(path.join(paths.osdPath, 'osd.traineddata.gz')),
    ]);
    return {
      available: true,
      version: `WASM ${await packageVersion(paths.packagePath) ?? 'bundled'}`,
      languages: ['eng'],
    };
  } catch (error) {
    return {
      available: false,
      reason: `Bundled OCR assets are unavailable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function statsFromTsv(tsv: string | null): BundledOcrResult['stats'] {
  const confidences: number[] = [];
  for (const line of (tsv ?? '').split(/\r?\n/).slice(1)) {
    const cols = line.split('\t');
    if (cols.length < 12 || !cols.slice(11).join('\t').trim()) continue;
    const confidence = Number(cols[10]);
    if (Number.isFinite(confidence) && confidence >= 0) confidences.push(confidence);
  }
  return {
    words: confidences.length,
    meanConfidence: confidences.length > 0
      ? confidences.reduce((sum, value) => sum + value, 0) / confidences.length
      : undefined,
    lowConfidenceWords: confidences.filter((value) => value < 60).length,
  };
}

/**
 * Fraction of multi-character words whose recognized box is clearly taller than wide.
 * Upright Latin text yields wide boxes; a quarter-turned scan that Tesseract segmented
 * as vertical lines yields tall ones. Used to corroborate a low-confidence OSD estimate.
 */
export function verticalWordFraction(words: Array<{ text: string; bbox: { x0: number; y0: number; x1: number; y1: number } }>): number {
  const candidates = words.filter((word) => word.text.length >= 3);
  if (candidates.length < 5) return 0;
  const tall = candidates.filter((word) => (word.bbox.y1 - word.bbox.y0) > 1.5 * (word.bbox.x1 - word.bbox.x0)).length;
  return tall / candidates.length;
}

const LOW_CONFIDENCE_ORIENTATION_MIN = 2;
const VERTICAL_WORD_FRACTION_MIN = 0.6;

function normalizedRadians(degrees: number): number {
  const signed = degrees > 180 ? degrees - 360 : degrees;
  return signed * Math.PI / 180;
}

export class BundledOcrSession {
  private recognitionWorker: Worker | null = null;
  private orientationWorker: Worker | null = null;
  private terminated = false;

  private constructor(
    private readonly autoOrient: boolean,
    private readonly dpi: number,
  ) {}

  static async create(options: {
    language: string;
    dpi: number;
    autoOrient: boolean;
    signal: AbortSignal;
  }): Promise<BundledOcrSession> {
    if (options.language !== 'eng') {
      throw new EngineError('DEPENDENCY_MISSING', 'The bundled OCR engine currently includes English only. Install native Tesseract for other languages.');
    }
    const paths = bundledPaths();
    const common = { workerPath: paths.workerPath, corePath: paths.corePath, cacheMethod: 'none' as const };
    const session = new BundledOcrSession(options.autoOrient, options.dpi);
    if (options.signal.aborted) throw new EngineError('CANCELED', 'OCR canceled.');
    try {
      session.recognitionWorker = await createWorker('eng', OEM.LSTM_ONLY, {
        ...common,
        langPath: paths.engPath,
      });
      await session.recognitionWorker.setParameters({
        tessedit_pageseg_mode: PSM.AUTO,
        user_defined_dpi: String(options.dpi),
      });
      if (options.autoOrient) {
        session.orientationWorker = await createWorker('osd', OEM.TESSERACT_ONLY, {
          ...common,
          langPath: paths.osdPath,
          legacyCore: true,
          legacyLang: true,
        });
        await session.orientationWorker.setParameters({ user_defined_dpi: String(options.dpi) });
      }
      return session;
    } catch (error) {
      await session.terminate();
      throw new EngineError('PROCESS_FAILED', `Bundled OCR initialization failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async abortable<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) throw new EngineError('CANCELED', 'OCR canceled.');
    return new Promise<T>((resolve, reject) => {
      const abort = () => {
        void this.terminate();
        reject(new EngineError('CANCELED', 'OCR canceled.'));
      };
      signal.addEventListener('abort', abort, { once: true });
      task.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  }

  async recognizePage(
    imagePath: string,
    options: { deskew: boolean; signal: AbortSignal },
  ): Promise<BundledOcrResult> {
    if (!this.recognitionWorker || this.terminated) {
      throw new EngineError('PROCESS_FAILED', 'Bundled OCR worker is not running.');
    }
    const warnings: string[] = [];
    let orientationDegrees: number | undefined;
    let orientationConfidence: number | undefined;
    let orientationRadians = 0;
    if (this.autoOrient && this.orientationWorker) {
      try {
        const detected = await this.abortable(this.orientationWorker.detect(imagePath), options.signal);
        orientationDegrees = detected.data.orientation_degrees ?? undefined;
        orientationConfidence = detected.data.orientation_confidence ?? undefined;
        if (orientationDegrees && (orientationConfidence ?? 0) >= 8) {
          orientationRadians = normalizedRadians(orientationDegrees);
        } else if (orientationDegrees && (orientationConfidence ?? 0) < 8) {
          warnings.push(`Orientation estimate ${orientationDegrees}° was not applied because confidence was low (${orientationConfidence?.toFixed(1) ?? 'unknown'}).`);
        }
      } catch (error) {
        if (options.signal.aborted) throw error;
        warnings.push(`Orientation detection was unavailable for this page: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    let deskewDegrees = orientationRadians === 0 && options.deskew
      ? await estimateDeskewDegrees(imagePath)
      : 0;
    let appliedRadians = orientationRadians || deskewDegrees * Math.PI / 180;
    let { result, words } = await this.recognizeWords(imagePath, appliedRadians, options.signal);

    // A quarter-turn estimate below the confidence threshold is corroborated geometrically:
    // if Tesseract read the unrotated page as predominantly vertical words, the turn is real.
    const lowConfidenceQuarterTurn = orientationRadians === 0
      && (orientationDegrees === 90 || orientationDegrees === 270)
      && (orientationConfidence ?? 0) >= LOW_CONFIDENCE_ORIENTATION_MIN;
    if (lowConfidenceQuarterTurn) {
      const fraction = verticalWordFraction(words);
      if (fraction >= VERTICAL_WORD_FRACTION_MIN) {
        orientationRadians = normalizedRadians(orientationDegrees!);
        deskewDegrees = 0;
        appliedRadians = orientationRadians;
        ({ result, words } = await this.recognizeWords(imagePath, appliedRadians, options.signal));
        const index = warnings.findIndex((warning) => warning.startsWith('Orientation estimate'));
        if (index >= 0) warnings.splice(index, 1);
        warnings.push(`Orientation estimate ${orientationDegrees}° had low confidence (${orientationConfidence?.toFixed(1)}) but was applied because ${Math.round(fraction * 100)}% of recognized words were vertical.`);
      }
    }
    if (orientationRadians !== 0) {
      warnings.push(`OCR analysis rotated ${Math.round(orientationRadians * 180 / Math.PI)}° for detected scan orientation; Folio mapped the word geometry back to the source page.`);
      if (options.deskew) warnings.push('Fine deskew was skipped because quarter-turn orientation correction was applied.');
    }
    return {
      stats: statsFromTsv(result.data.tsv),
      words,
      appliedRotationDegrees: appliedRadians * 180 / Math.PI,
      warnings,
      orientationDegrees,
      orientationConfidence,
      deskewDegrees: orientationRadians === 0 && options.deskew ? deskewDegrees : undefined,
    };
  }

  private async recognizeWords(imagePath: string, rotateRadians: number, signal: AbortSignal) {
    const result = await this.abortable(this.recognitionWorker!.recognize(
      imagePath,
      { rotateRadians },
      { blocks: true, tsv: true },
    ), signal);
    const words = result.data.blocks?.flatMap((block) => block.paragraphs.flatMap((paragraph) =>
      paragraph.lines.flatMap((line) => line.words
        .filter((word) => word.text.trim())
        .map((word) => ({
          text: word.text.trim(),
          confidence: word.confidence,
          bbox: word.bbox,
          context: line.text.trim(),
        }))),
    )) ?? parseTsvWords(result.data.tsv ?? '');
    return { result, words };
  }

  async terminate(): Promise<void> {
    if (this.terminated) return;
    this.terminated = true;
    const workers = [this.recognitionWorker, this.orientationWorker].filter((worker): worker is Worker => Boolean(worker));
    this.recognitionWorker = null;
    this.orientationWorker = null;
    await Promise.all(workers.map(async (worker) => worker.terminate().catch(() => undefined)));
  }
}
