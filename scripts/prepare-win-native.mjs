// Materialize Folio's Windows-only canvas prebuild without replacing the
// host-native optional dependencies needed to build on macOS/Linux.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const packageName = '@napi-rs/canvas-win32-x64-msvc';
const version = manifest.optionalDependencies?.[packageName];
const targetDir = path.join(root, 'node_modules', '@napi-rs', 'canvas-win32-x64-msvc');
const binary = path.join(targetDir, 'skia.win32-x64-msvc.node');

function isPeBinary(filePath) {
  if (!fs.existsSync(filePath)) return false;
  const header = Buffer.alloc(2);
  const descriptor = fs.openSync(filePath, 'r');
  try {
    return fs.readSync(descriptor, header, 0, header.length, 0) === 2 && header.toString('ascii') === 'MZ';
  } finally {
    fs.closeSync(descriptor);
  }
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(command)} exited with status ${result.status}`);
}

if (!version) throw new Error(`${packageName} must be pinned in optionalDependencies.`);

if (isPeBinary(binary)) {
  console.log('windows native canvas prebuild ok');
} else {
  const npmCli = process.env.npm_execpath;
  if (!npmCli) throw new Error('Run this helper through npm so npm_execpath is available.');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-win-native-'));
  try {
    run(process.execPath, [npmCli, 'pack', `${packageName}@${version}`, '--pack-destination', tempDir]);
    const archive = fs.readdirSync(tempDir).find((name) => name.endsWith('.tgz'));
    if (!archive) throw new Error(`npm pack did not produce an archive for ${packageName}.`);
    fs.mkdirSync(targetDir, { recursive: true });
    run('tar', ['-xzf', path.join(tempDir, archive), '-C', targetDir, '--strip-components=1']);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  if (!isPeBinary(binary)) throw new Error(`Downloaded ${packageName}, but its native binary is not Windows PE.`);
  console.log('windows native canvas prebuild downloaded and verified');
}
