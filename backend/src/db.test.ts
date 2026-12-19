import { Pool } from 'pg';

// These tests exercise the DB layer's observability hooks (pool gauge metrics
// and slow query logging). They are written against the public surface of
// `backend/src/db.ts` and use a lightweight fake pool so no live database is
// required.

describe('db observability', () => {
  const originalEnv = process.env;

  afterEach(() => {
    process.env = originalEnv;
    jest.resetModules();
    jest.restoreAllMocks();
  });

  describe('pool gauge metrics', () => {
    it('reports total, idle and waiting connection counts', async () => {
      const fakePool = {
        totalCount: 10,
        idleCount: 4,
        waitingCount: 2,
        query: jest.fn().mockResolvedValue({ rows: [] }),
        on: jest.fn(),
        end: jest.fn().mockResolvedValue(undefined),
      } as unknown as Pool;

      jest.doMock('pg', () => ({ Pool: jest.fn(() => fakePool) }));

      const db = await import('./db');

      const metrics = db.getPoolMetrics();

      expect(metrics).toEqual({
        total: 10,
        idle: 4,
        waiting: 2,
      });
    });

    it('exposes pool metrics through the exported pool instance', async () => {
      const fakePool = {
        totalCount: 3,
        idleCount: 1,
        waitingCount: 0,
        query: jest.fn().mockResolvedValue({ rows: [] }),
        on: jest.fn(),
        end: jest.fn().mockResolvedValue(undefined),
      } as unknown as Pool;

      jest.doMock('pg', () => ({ Pool: jest.fn(() => fakePool) }));

      const db = await import('./db');

      expect(db.pool.totalCount).toBe(3);
      expect(db.pool.idleCount).toBe(1);
      expect(db.pool.waitingCount).toBe(0);
    });
  });

  describe('slow query logging', () => {
    it('logs a warning when a query exceeds the configured threshold', async () => {
      process.env.SLOW_QUERY_THRESHOLD_MS = '10';

      const fakePool = {
        totalCount: 1,
        idleCount: 1,
        waitingCount: 0,
        query: jest.fn().mockImplementation(
          () =>
            new Promise((resolve) =>
              setTimeout(() => resolve({ rows: [] }), 25),
            ),
        ),
        on: jest.fn(),
        end: jest.fn().mockResolvedValue(undefined),
      } as unknown as Pool;

      jest.doMock('pg', () => ({ Pool: jest.fn(() => fakePool) }));

      const warnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);

      const db = await import('./db');

      await db.query('SELECT 1');

      expect(warnSpy).toHaveBeenCalled();
      const logged = warnSpy.mock.calls.map((args) => args.join(' ')).join('\n');
      expect(logged).toMatch(/slow query/i);
      expect(logged).toContain('SELECT 1');
    });

    it('does not log when a query is under the threshold', async () => {
      process.env.SLOW_QUERY_THRESHOLD_MS = '1000';

      const fakePool = {
        totalCount: 1,
        idleCount: 1,
        waitingCount: 0,
        query: jest.fn().mockResolvedValue({ rows: [] }),
        on: jest.fn(),
        end: jest.fn().mockResolvedValue(undefined),
      } as unknown as Pool;

      jest.doMock('pg', () => ({ Pool: jest.fn(() => fakePool) }));

      const warnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);

      const db = await import('./db');

      await db.query('SELECT 1');

      expect(warnSpy).not.toHaveBeenCalled();
    });
  });
});
