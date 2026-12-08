import fs from 'node:fs/promises';
import path from 'node:path';
import type { EngineCapability } from '../../shared/models';
import { EngineError } from '../engine/errors';
import { runProcess } from './processRunner';
import { probeBundledTesseract } from './tesseractWasm';
import { estimateDeskewDegrees } from './preprocess';
import { parseTsvWords, type OcrSourceWord } from './ocrWords';

const COMMON_PATHS = process.platform === 'win32'
  ? [
      'C:\\Program Files\\Tesseract-OCR\\tesseract.exe',
      'C:\\Program Files (x86)\\Tesseract-OCR\\tesseract.exe',
    ]
  : [
      '/opt/homebrew/bin/tesseract',
      '/usr/local/bin/tesseract',
      '/usr/bin/tesseract',
      '/opt/miniconda3/bin/tesseract',
    ];

async function executableFile(candidate: string): Promise<boolean> {
  try {
    await fs.access(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function findTesseract(): Promise<string | null> {
  const requested = process.env.FOLIO_TESSERACT_PATH;
  if (requested && await executableFile(requested)) return requested;
  const names = process.platform === 'win32' ? ['tesseract.exe'] : ['tesseract'];
  const pathEntries = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const candidate of [...COMMON_PATHS, ...pathEntries.flatMap((dir) => names.map((name) => path.join(dir, name)))]) {
    if (await executableFile(candidate)) return candidate;
  }
  return null;
}

function firstVersionLine(output: string): string | undefined {
  const line = output.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
  return line?.replace(/^tesseract\s+/i, '');
}

export async function probeNativeTesseract(): Promise<EngineCapability> {
  const executable = await findTesseract();
  if (!executable) {
    return { available: false, reason: 'Tesseract 5 was not found. Install it or set FOLIO_TESSERACT_PATH.' };
  }
  try {
    const versionRun = await runProcess(executable, ['--version']);
    const langsRun = await runProcess(executable, ['--list-langs']);
    const languages = langsRun.stdout.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !/^List of available languages/i.test(s));
    return {
      available: versionRun.exitCode === 0,
      path: executable,
      version: firstVersionLine(versionRun.stdout || versionRun.stderr),
      languages,
      reason: versionRun.exitCode === 0 ? undefined : versionRun.stderr.trim(),
    };
  } catch (error) {
    return { available: false, path: executable, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Capability exposed to the UI: native when present, otherwise Folio's local WASM fallback. */
export async function probeTesseract(): Promise<EngineCapability> {
  const preference = process.env.FOLIO_OCR_ENGINE ?? 'auto';
  if (preference === 'bundled') return probeBundledTesseract();
  const native = await probeNativeTesseract();
  if (native.available || preference === 'native') return native;
  return probeBundledTesseract();
}

export interface OcrStats {
  words: number;
  meanConfidence?: number;
  lowConfidenceWords: number;
}

interface OrientationResult {
  degrees?: number;
  rotationDegrees?: number;
  confidence?: number;
  warning?: string;
}

async function detectOrientation(
  executable: string,
  imagePath: string,
  signal: AbortSignal,
): Promise<OrientationResult> {
  const detected = await runProcess(executable, [imagePath, 'stdout', '-l', 'osd', '--psm', '0'], { signal });
  const output = `${detected.stdout}\n${detected.stderr}`;
  if (detected.exitCode !== 0) {
    return { warning: `Orientation detection failed: ${output.trim() || `exit ${detected.exitCode}`}` };
  }
  const degrees = Number(/Orientation in degrees:\s*([\d.]+)/i.exec(output)?.[1]);
  const confidence = Number(/Orientation confidence:\s*([\d.]+)/i.exec(output)?.[1]);
  const rotation = Number(/^Rotate:\s*([\d.]+)/im.exec(output)?.[1]);
  return {
    degrees: Number.isFinite(degrees) ? degrees : undefined,
    rotationDegrees: Number.isFinite(rotation) ? (rotation > 180 ? rotation - 360 : rotation) : undefined,
    confidence: Number.isFinite(confidence) ? confidence : undefined,
  };
}

export async function recognizePage(
  executable: string,
  imagePath: string,
  outputBase: string,
  options: {
    language: string;
    dpi: number;
    signal: AbortSignal;
    autoOrient: boolean;
    deskew: boolean;
    supportsOsd: boolean;
  },
): Promise<{
  pdfPath: string;
  stats: OcrStats;
  warnings: string[];
  orientationDegrees?: number;
  orientationConfidence?: number;
  deskewDegrees?: number;
  words: OcrSourceWord[];
  appliedRotationDegrees: number;
}> {
  const orientation = options.autoOrient && options.supportsOsd
    ? await detectOrientation(executable, imagePath, options.signal)
    : options.autoOrient
      ? { warning: 'Native Tesseract has no osd language data; automatic orientation was skipped.' }
      : {};
  const deskewDegrees = options.deskew ? await estimateDeskewDegrees(imagePath) : undefined;
  const result = await runProcess(executable, [
    imagePath,
    outputBase,
    '-l',
    options.language,
    '--dpi',
    String(options.dpi),
    '--psm',
    options.autoOrient && options.supportsOsd ? '1' : '3',
    ...(options.deskew ? ['-c', 'textord_straight_baselines=1'] : []),
    '-c',
    'textonly_pdf=1',
    'tsv',
    'pdf',
  ], { signal: options.signal });
  if (result.exitCode !== 0) {
    throw new EngineError('PROCESS_FAILED', `Tesseract failed: ${(result.stderr || result.stdout).trim() || `exit ${result.exitCode}`}`);
  }
  const tsvPath = `${outputBase}.tsv`;
  const pdfPath = `${outputBase}.pdf`;
  const tsv = await fs.readFile(tsvPath, 'utf8');
  const confidences: number[] = [];
  for (const line of tsv.split(/\r?\n/).slice(1)) {
    const cols = line.split('\t');
    if (cols.length < 12 || !cols.slice(11).join('\t').trim()) continue;
    const confidence = Number(cols[10]);
    if (Number.isFinite(confidence) && confidence >= 0) confidences.push(confidence);
  }
  const mean = confidences.length > 0
    ? confidences.reduce((sum, value) => sum + value, 0) / confidences.length
    : undefined;
  return {
    pdfPath,
    stats: {
      words: confidences.length,
      meanConfidence: mean,
      lowConfidenceWords: confidences.filter((value) => value < 60).length,
    },
    warnings: [
      ...(orientation.warning ? [orientation.warning] : []),
      ...result.stderr.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
    ],
    orientationDegrees: orientation.degrees,
    orientationConfidence: orientation.confidence,
    deskewDegrees,
    words: parseTsvWords(tsv),
    appliedRotationDegrees: orientation.rotationDegrees ?? deskewDegrees ?? 0,
  };
}
