// @vitest-environment node
/**
 * dbOps must settle when database setup fails.
 *
 * Regression: dbOps awaited getDb() inside a `new Promise(async ...)` executor, so a setup
 * failure became an unhandled rejection and the returned promise never settled. A worker run
 * waiting on its first query hung at "0 of N" forever.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  initializePersistenceTables: vi.fn(async () => {}),
  migratePersistenceSchema: vi.fn(async () => {}),
  runMigrations: vi.fn(async () => {}),
}));

vi.mock('../../store/persistence-db', () => ({
  initializePersistenceTables: mocks.initializePersistenceTables,
  migratePersistenceSchema: mocks.migratePersistenceSchema,
}));

vi.mock('../migrations/runner', () => ({
  runMigrations: mocks.runMigrations,
}));

import { dbOps, closeDb } from '../db';
import { runInScope } from '../../agent/agent-scope';

/** Fails the test instead of hanging it when a promise never settles. */
function settleWithin<T>(promise: Promise<T>, ms = 10000): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`did not settle within ${ms}ms`)), ms)),
  ]);
}

describe('dbOps when database setup fails', () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };

  beforeEach(() => {
    unhandled.length = 0;
    process.on('unhandledRejection', onUnhandled);
    mocks.initializePersistenceTables.mockReset().mockResolvedValue(undefined);
    mocks.migratePersistenceSchema.mockReset().mockResolvedValue(undefined);
    mocks.runMigrations.mockReset().mockResolvedValue(undefined);
  });

  afterEach(async () => {
    process.off('unhandledRejection', onUnhandled);
    await closeDb();
  });

  it('rejects every method instead of hanging, with no unhandled rejection', async () => {
    const setupError = Object.assign(new Error('SQLITE_CONSTRAINT: FOREIGN KEY constraint failed'), { code: 'SQLITE_CONSTRAINT' });
    mocks.initializePersistenceTables.mockRejectedValue(setupError);

    await runInScope('worker', async () => {
      await expect(settleWithin(dbOps.get('SELECT 1 AS one'))).rejects.toThrow('FOREIGN KEY constraint failed');
      await expect(settleWithin(dbOps.all('SELECT 1 AS one'))).rejects.toThrow('FOREIGN KEY constraint failed');
      await expect(settleWithin(dbOps.run('SELECT 1'))).rejects.toThrow('FOREIGN KEY constraint failed');
      await expect(settleWithin(dbOps.exec('SELECT 1'))).rejects.toThrow('FOREIGN KEY constraint failed');
    });

    // Give any stray rejection a tick to surface.
    await new Promise((r) => setTimeout(r, 50));
    expect(unhandled).toEqual([]);
  });

  it('retries setup on the next call instead of reusing a half-initialised database', async () => {
    mocks.initializePersistenceTables.mockRejectedValueOnce(new Error('setup failed once'));

    await runInScope('worker', async () => {
      await expect(settleWithin(dbOps.get('SELECT 1 AS one'))).rejects.toThrow('setup failed once');
      const row = await settleWithin(dbOps.get('SELECT 1 AS one'));
      expect(row).toEqual({ one: 1 });
    });

    expect(mocks.initializePersistenceTables).toHaveBeenCalledTimes(2);
  });

  it('keeps the database usable when a migration fails', async () => {
    mocks.runMigrations.mockRejectedValue(new Error('SQLITE_CONSTRAINT: FOREIGN KEY constraint failed'));
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      await runInScope('worker', async () => {
        const row = await settleWithin(dbOps.get('SELECT 1 AS one'));
        expect(row).toEqual({ one: 1 });
      });
      expect(errorLog.mock.calls.some((args) => String(args[0]).includes('Migrations failed'))).toBe(true);
      expect(mocks.initializePersistenceTables).toHaveBeenCalledTimes(1);
    } finally {
      errorLog.mockRestore();
    }
  });
});
