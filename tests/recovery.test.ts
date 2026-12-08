import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import * as sessions from '../src/main/sessions';
import { EngineError } from '../src/main/engine';
import { RecoveryJournal } from '../src/main/recovery';
import type { RecoveryEntry } from '../src/shared/models';
import { makePdf } from './helpers';

let temp: string;

beforeEach(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'folio-recovery-test-'));
  await sessions.setRecoveryDir(path.join(temp, 'recovery'));
});

describe('session crash journal', () => {
  it('serializes concurrent writes for one session without temp-file collisions', async () => {
    const journal = new RecoveryJournal(path.join(temp, 'concurrent'));
    const base: RecoveryEntry = {
      sessionId: 'same-session',
      sourcePath: path.join(temp, 'source.pdf'),
      sourceSize: 1,
      sourceMtimeMs: 1,
      ops: [],
      cursor: 0,
      annotations: [],
      formValues: [],
      updatedAt: 0,
    };
    const results = await Promise.allSettled(
      Array.from({ length: 100 }, (_, updatedAt) => journal.put({ ...base, updatedAt })),
    );
    expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
    expect((await journal.get(base.sessionId))?.updatedAt).toBe(99);
  });

  it('restores structural edits and renderer annotations without modifying the source', async () => {
    const sourcePath = path.join(temp, 'source.pdf');
    const original = await makePdf(2, 'Recovery');
    await fs.writeFile(sourcePath, original);
    const opened = await sessions.openSession(sourcePath);
    await sessions.applyOps(opened.session.id, [{ type: 'rotate', pages: [0], delta: 90 }]);
    await sessions.journalAnnotations(opened.session.id, [{
      id: 'note-1',
      kind: 'note',
      pageIndex: 0,
      rects: [{ x: 80, y: 600, w: 0, h: 0 }],
      color: [1, 0.8, 0],
      opacity: 1,
      contents: 'Recovered note',
      author: 'Tester',
      createdAt: 1,
    }]);
    await sessions.journalRedactions(opened.session.id, [{
      id: 'redaction-1',
      pageIndex: 1,
      rect: { x: 90, y: 520, w: 140, h: 36 },
    }]);

    const entries = await sessions.listRecoverable();
    expect(entries).toHaveLength(1);
    const restored = await sessions.recoverSession(opened.session.id);
    const restoredDoc = await PDFDocument.load(restored.bytes);
    expect(restoredDoc.getPage(0).getRotation().angle).toBe(90);
    expect(restored.annotations[0]?.contents).toBe('Recovered note');
    expect(restored.redactions).toEqual([{
      id: 'redaction-1',
      pageIndex: 1,
      rect: { x: 90, y: 520, w: 140, h: 36 },
    }]);
    expect(new Uint8Array(await fs.readFile(sourcePath))).toEqual(original);
  });

  it('refuses replay when the source changed', async () => {
    const sourcePath = path.join(temp, 'changed.pdf');
    await fs.writeFile(sourcePath, await makePdf(1, 'Before'));
    const opened = await sessions.openSession(sourcePath);
    await sessions.applyOps(opened.session.id, [{ type: 'rotate', pages: [0], delta: 90 }]);
    await fs.writeFile(sourcePath, await makePdf(2, 'After'));
    await expect(sessions.recoverSession(opened.session.id)).rejects.toSatisfy(
      (error: unknown) => error instanceof EngineError && error.code === 'SOURCE_CHANGED',
    );
  });

  it('does not commit an earlier operation when a later batch operation fails', async () => {
    const sourcePath = path.join(temp, 'transactional-batch.pdf');
    const targetPath = path.join(temp, 'transactional-batch-saved.pdf');
    await fs.writeFile(sourcePath, await makePdf(1, 'Transactional batch'));
    const opened = await sessions.openSession(sourcePath);

    await expect(sessions.applyOps(opened.session.id, [
      { type: 'rotate', pages: [0], delta: 90 },
      { type: 'rotate', pages: [99], delta: 90 },
    ])).rejects.toBeInstanceOf(EngineError);

    const saved = await sessions.saveSession(opened.session.id, {
      targetPath,
      overwrite: false,
      annotations: [],
      formValues: [],
    });
    expect((await PDFDocument.load(saved.bytes)).getPage(0).getRotation().angle).toBe(0);
  });

  it('keeps apply and undo authoritative state unchanged when recovery persistence fails', async () => {
    const sourcePath = path.join(temp, 'transactional-journal.pdf');
    const targetPath = path.join(temp, 'transactional-journal-saved.pdf');
    await fs.writeFile(sourcePath, await makePdf(1, 'Transactional journal'));
    const opened = await sessions.openSession(sourcePath);
    const recoveryPath = path.join(temp, 'recovery');

    await fs.rm(recoveryPath, { recursive: true, force: true });
    await fs.writeFile(recoveryPath, 'not a directory');
    await expect(sessions.applyOps(opened.session.id, [
      { type: 'rotate', pages: [0], delta: 90 },
    ])).rejects.toBeDefined();

    await sessions.setRecoveryDir(path.join(temp, 'recovery-restored'));
    await sessions.applyOps(opened.session.id, [{ type: 'rotate', pages: [0], delta: 90 }]);

    const secondRecoveryPath = path.join(temp, 'recovery-restored');
    await fs.rm(secondRecoveryPath, { recursive: true, force: true });
    await fs.writeFile(secondRecoveryPath, 'not a directory');
    await expect(sessions.undo(opened.session.id)).rejects.toBeDefined();

    await sessions.setRecoveryDir(path.join(temp, 'recovery-final'));
    const saved = await sessions.saveSession(opened.session.id, {
      targetPath,
      overwrite: false,
      annotations: [],
      formValues: [],
    });
    expect((await PDFDocument.load(saved.bytes)).getPage(0).getRotation().angle).toBe(90);
  });

  it('refuses an unconfirmed source overwrite through a symlinked parent path', async () => {
    const realDirectory = path.join(temp, 'real');
    const aliasDirectory = path.join(temp, 'alias');
    await fs.mkdir(realDirectory);
    await fs.symlink(realDirectory, aliasDirectory, process.platform === 'win32' ? 'junction' : 'dir');
    const sourcePath = path.join(realDirectory, 'document.pdf');
    const original = await makePdf(1, 'Alias source');
    await fs.writeFile(sourcePath, original);
    const opened = await sessions.openSession(sourcePath);
    await sessions.applyOps(opened.session.id, [{ type: 'rotate', pages: [0], delta: 90 }]);

    await expect(sessions.saveSession(opened.session.id, {
      targetPath: path.join(aliasDirectory, 'document.pdf'),
      overwrite: false,
      annotations: [],
      formValues: [],
    })).rejects.toSatisfy((error: unknown) => error instanceof EngineError && error.code === 'INVALID_OP');
    expect(new Uint8Array(await fs.readFile(sourcePath))).toEqual(original);
  });

  it('does not overwrite the source when its promised backup cannot be created', async () => {
    const sourcePath = path.join(temp, 'backup-required.pdf');
    const original = await makePdf(1, 'Backup required');
    await fs.writeFile(sourcePath, original);
    const opened = await sessions.openSession(sourcePath);
    await sessions.applyOps(opened.session.id, [{ type: 'rotate', pages: [0], delta: 90 }]);
    const blockedBackupPath = path.join(temp, 'backup-is-a-file');
    await fs.writeFile(blockedBackupPath, 'not a directory');
    sessions.setBackupDir(blockedBackupPath);

    await expect(sessions.saveSession(opened.session.id, {
      targetPath: sourcePath,
      overwrite: true,
      annotations: [],
      formValues: [],
    })).rejects.toSatisfy((error: unknown) => error instanceof EngineError && error.code === 'IO_ERROR');
    expect(new Uint8Array(await fs.readFile(sourcePath))).toEqual(original);
    sessions.setBackupDir(path.join(temp, 'backups-restored'));
  });
});
