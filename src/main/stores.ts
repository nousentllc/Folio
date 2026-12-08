// Versioned JSON stores for settings and recent files, written atomically to
// userData. Phase 5 replaces this with SQLite for library indexing; the
// interfaces here stay stable (see docs/STORAGE.md).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { RecentEntry, Settings } from '../shared/models';
import { log } from './logger';

const MAX_RECENTS = 30;

let baseDir: string | null = null;

export function initStores(userDataDir: string): void {
  baseDir = userDataDir;
  fs.mkdirSync(userDataDir, { recursive: true });
}

function storePath(name: string): string {
  if (!baseDir) throw new Error('Stores not initialized');
  return path.join(baseDir, name);
}

function readJson<T>(name: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(storePath(name), 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJson(name: string, value: unknown): void {
  const target = storePath(name);
  const tmp = `${target}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
    fs.renameSync(tmp, target);
  } catch (e) {
    log('warn', 'store.write.failed', { name, error: String(e) });
  }
}

// ---- Settings ----

const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  authorName: os.userInfo().username || 'Folio user',
  schemaVersion: 1,
};

export function getSettings(): Settings {
  return { ...DEFAULT_SETTINGS, ...readJson<Partial<Settings>>('settings.json', {}) };
}

export function setSettings(patch: Partial<Settings>): Settings {
  const next = { ...getSettings(), ...patch, schemaVersion: 1 };
  writeJson('settings.json', next);
  return next;
}

// ---- Recents ----

export function getRecents(): RecentEntry[] {
  const list = readJson<RecentEntry[]>('recents.json', []);
  return list.filter((r) => typeof r.path === 'string');
}

function saveRecents(list: RecentEntry[]): void {
  const pinned = list.filter((r) => r.pinned);
  const rest = list.filter((r) => !r.pinned).slice(0, MAX_RECENTS);
  writeJson('recents.json', [...pinned, ...rest]);
}

export function touchRecent(filePath: string, patch: Partial<RecentEntry> = {}): RecentEntry[] {
  const list = getRecents();
  const existing = list.find((r) => r.path === filePath);
  const entry: RecentEntry = {
    path: filePath,
    name: path.basename(filePath),
    pinned: false,
    ...existing,
    ...patch,
    lastOpened: Date.now(),
  };
  const next = [entry, ...list.filter((r) => r.path !== filePath)];
  next.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastOpened - a.lastOpened);
  saveRecents(next);
  return next;
}

export function updateRecent(filePath: string, patch: Partial<RecentEntry>): void {
  const list = getRecents();
  const existing = list.find((r) => r.path === filePath);
  if (!existing) return;
  Object.assign(existing, patch);
  saveRecents(list);
}

export function removeRecent(filePath: string): RecentEntry[] {
  const next = getRecents().filter((r) => r.path !== filePath);
  saveRecents(next);
  return next;
}

export function clearRecents(): RecentEntry[] {
  const pinned = getRecents().filter((r) => r.pinned);
  saveRecents(pinned);
  return pinned;
}
