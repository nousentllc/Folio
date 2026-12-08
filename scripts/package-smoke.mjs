// Package Folio, launch the packaged binary with an isolated profile, and
// require the full reader + OCR + forms screenshot/output contract to pass.
import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, '.smoke-packaged');
execSync('npm run package', { cwd: root, stdio: 'inherit' });
execSync('node scripts/make-fixtures.mjs', { cwd: root, stdio: 'inherit' });
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const executable = process.platform === 'darwin'
  ? path.join(root, 'release', `mac-${process.arch}`, 'Folio.app', 'Contents', 'MacOS', 'Folio')
  : process.platform === 'win32'
    ? path.join(root, 'release', 'win-unpacked', 'Folio.exe')
    : path.join(root, 'release', 'linux-unpacked', 'folio');

const child = spawn(executable, [], {
  cwd: root,
  env: {
    ...process.env,
    FOLIO_SMOKE_OUT: outDir,
    FOLIO_SMOKE_FILE: path.join(root, 'tests', 'fixtures', 'sample.pdf'),
    FOLIO_SMOKE_USER_DATA: path.join(outDir, 'user-data'),
  },
  stdio: 'inherit',
});
const timeout = setTimeout(() => child.kill('SIGKILL'), 240_000);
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
  const missing = expected.filter((name) => !fs.existsSync(path.join(outDir, `${name}.png`)));
  if (code === 0 && missing.length === 0) {
    console.log(`[package-smoke] PASS — ${executable}`);
    process.exit(0);
  }
  console.error(`[package-smoke] FAIL — exit ${code}, missing: ${missing.join(', ') || 'none'}`);
  process.exit(1);
});
