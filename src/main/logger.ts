// Structured JSON-lines logging to userData/logs/folio.log plus console echo.
// Initialized lazily so engine/tests never touch Electron.
import fs from 'node:fs';
import path from 'node:path';

type Level = 'debug' | 'info' | 'warn' | 'error';

let logFile: string | null = null;

export function initLogger(userDataDir: string): void {
  const dir = path.join(userDataDir, 'logs');
  fs.mkdirSync(dir, { recursive: true });
  logFile = path.join(dir, 'folio.log');
}

export function log(level: Level, event: string, data?: Record<string, unknown>): void {
  const entry = { ts: new Date().toISOString(), level, event, ...data };
  const line = JSON.stringify(entry);
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);
  if (logFile) {
    fs.appendFile(logFile, line + '\n', () => undefined);
  }
}
