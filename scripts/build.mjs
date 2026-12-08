// Folio build pipeline: bundles main, preload, and renderer with esbuild and
// copies static assets (pdf.js worker, cmaps, standard fonts, index.html).
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

fs.rmSync(dist, { recursive: true, force: true });

const common = {
  bundle: true,
  logLevel: 'warning',
  absWorkingDir: root,
};

await esbuild.build({
  ...common,
  entryPoints: ['src/main/index.ts'],
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: [
    'electron',
    '@napi-rs/canvas',
    'pdfjs-dist',
    'tesseract.js',
    'tesseract.js-core',
    '@tesseract.js-data/eng',
    '@tesseract.js-data/osd',
  ],
  outfile: 'dist/main/index.cjs',
});

await esbuild.build({
  ...common,
  entryPoints: ['src/preload/index.ts'],
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron'],
  outfile: 'dist/preload/index.cjs',
});

await esbuild.build({
  ...common,
  entryPoints: ['src/renderer/main.tsx'],
  platform: 'browser',
  format: 'esm',
  target: ['chrome128'],
  outdir: 'dist/renderer/assets',
  entryNames: 'main',
  jsx: 'automatic',
});

// Static assets
const rendererDist = path.join(dist, 'renderer');
fs.copyFileSync(path.join(root, 'src/renderer/index.html'), path.join(rendererDist, 'index.html'));
fs.copyFileSync(path.join(root, 'assets/folio-owl.png'), path.join(rendererDist, 'assets/folio-owl.png'));

const pdfjs = path.join(root, 'node_modules/pdfjs-dist');
fs.copyFileSync(path.join(pdfjs, 'build/pdf.worker.min.mjs'), path.join(rendererDist, 'assets/pdf.worker.min.mjs'));
fs.cpSync(path.join(pdfjs, 'cmaps'), path.join(rendererDist, 'assets/cmaps'), { recursive: true });
fs.cpSync(path.join(pdfjs, 'standard_fonts'), path.join(rendererDist, 'assets/standard_fonts'), { recursive: true });

console.log('build ok');
