import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { openAppTrace } from '../default.js';

const opened = vi.hoisted(() => [] as { path: string; readonly: boolean }[]);

vi.mock('node:module', async importOriginal => {
  const module = await importOriginal<typeof import('node:module')>();
  const { DatabaseSync } = module.createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  // Stands in for the better-sqlite3 driver, so the test sees every connection made through it.
  class Driver {
    private readonly db: InstanceType<typeof DatabaseSync>;
    constructor(path: string, options: { readonly?: boolean }) {
      opened.push({ path, readonly: options.readonly ?? false });
      this.db = new DatabaseSync(path, { readOnly: options.readonly ?? false });
    }
    exec(sql: string) { this.db.exec(sql); }
    prepare(sql: string) { return this.db.prepare(sql); }
    get inTransaction() { return this.db.isTransaction; }
    close() { this.db.close(); }
  }
  return {
    ...module,
    createRequire: (from: string) => (name: string) => (name === 'better-sqlite3' ? Driver : module.createRequire(from)(name)),
  };
});

it('reads an open app trace through the writer\'s own driver, including what is still queued', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'trace-reader-'));
  const builtin = vi.spyOn(process, 'getBuiltinModule');
  const trace = openAppTrace({ appName: 'test', dataDir, development: true });
  try {
    trace.port.trackOperation({ name: 'load-page' }).end({ outcome: 'completed', failed: false });
    const { rows } = await trace.timings.readTimings({});

    expect(rows.map(row => row.name)).toContain('load-page');
    expect(opened).toContainEqual({ path: join(dataDir, 'traces', 'test.sqlite'), readonly: true });
    // A second SQLite library on the same file would drop the writer's locks when it closed.
    expect(builtin).not.toHaveBeenCalledWith('node:sqlite');
  } finally {
    await trace.dispose();
    builtin.mockRestore();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it('reads a trace that is off as empty', async () => {
  const { timings } = openAppTrace({ appName: 'test', dataDir: '.', development: false });
  expect(await timings.readTimings({})).toEqual({ rows: [], truncated: false, recording: false });
  expect(await timings.readSlowest({})).toEqual([]);
  expect(await timings.readLaunches!({})).toEqual({ launches: [], truncated: false, recording: false });
});
