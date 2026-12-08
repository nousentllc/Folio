// End-to-end smoke run: build, generate fixtures, launch the real app with
// the smoke harness enabled, and verify the captured screenshots exist.
import { execSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = process.env.FOLIO_SMOKE_OUT ?? path.join(root, '.smoke');

execSync('node scripts/build.mjs', { cwd: root, stdio: 'inherit' });
execSync('node scripts/make-fixtures.mjs', { cwd: root, stdio: 'inherit' });

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const electron = require('electron'); // path to the Electron binary
const child = spawn(electron, ['.'], {
  cwd: root,
  env: {
    ...process.env,
    FOLIO_SMOKE_OUT: outDir,
    FOLIO_SMOKE_FILE: path.join(root, 'tests', 'fixtures', 'sample.pdf'),
    FOLIO_SMOKE_USER_DATA: path.join(outDir, 'user-data'),
  },
  stdio: 'inherit',
});

const timeout = setTimeout(() => {
  console.error('[smoke] global timeout, killing app');
  child.kill('SIGKILL');
}, 240_000);

child.on('exit', (code) => {
  clearTimeout(timeout);
  const expected = [
    '01-start', '02-document', '03-search', '04-annotate', '05-saved',
    '06-organizer', '07-palette', '08-conversion-center', '09-ocr-complete',
    '10-ocr-review', '11-ocr-corrected',
    '12-forms', '13-forms-filled', '14-forms-saved', '15-forms-reopened',
    '16-forms-cleared', '17-forms-reverted', '18-flattenable-form', '19-forms-flattened',
    '20-page-overlay-dialog', '21-page-overlay-rotated',
    '22-redaction-marked', '23-redaction-confirmation', '24-redaction-report', '25-redacted-reopened',
  ];
  const missing = expected.filter((n) => !fs.existsSync(path.join(outDir, `${n}.png`)));
  if (code === 0 && missing.length === 0) {
    console.log(`[smoke] PASS — screenshots in ${outDir}`);
    process.exit(0);
  }
  console.error(`[smoke] FAIL — exit ${code}, missing: ${missing.join(', ') || 'none'}`);
  process.exit(1);
});
