import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FatalCrashReport } from '@jini-ai/core/contracts/observability-module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqliteTraceDatabase } from '../contract.js';
import { readWaitingCrashes } from '../crash-files.js';
import { importCrashes, storeCrashes } from '../crash-import.js';
import { createSqliteTraceStore, type SqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'unit', commit: 'abc' };
const span = { spanId: 's1', traceId: 't1', parentSpanId: null, kind: 'custom', name: 'work', startedAt: 1_000 } as const;

let folder: string;
let path: string;
let failures: unknown[];
let stores: SqliteTraceStore[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'trace-crash-'));
  path = join(folder, 'trace.sqlite');
  failures = [];
  stores = [];
});

afterEach(async () => {
  for (const store of stores) await store.close({});
  rmSync(folder, { recursive: true, force: true });
});

function openStore(
  extra: Partial<Parameters<typeof createSqliteTraceStore>[0]> = {},
  optional: Parameters<typeof createSqliteTraceStore>[1] = {},
): SqliteTraceStore {
  const store = createSqliteTraceStore(
    { open: ({ path: file }) => openTestTraceDatabase(file).db, path, tags, ...extra },
    { onFailure: failure => { failures.push(failure); }, ...optional },
  );
  stores.push(store);
  return store;
}

function crash(crashId: string, at = 1_000): FatalCrashReport['crash'] {
  return { kind: 'process_crash', crashId, at, role: 'daemon', launchId: null, appVersion: '1.0.0', reason: 'oom', exitCode: null };
}

async function rows(sql: string) {
  using reader = openTestTraceDatabase(path);
  return await reader.db.query({ sql });
}

/** Opening happens on the first write; this makes one and waits for it. */
async function open(store: SqliteTraceStore): Promise<void> {
  store.recordSpan(span);
  await store.flush({});
}

const waiting = () => readdirSync(`${path}.crashes`);
const waitingText = () => waiting().map(name => readFileSync(join(`${path}.crashes`, name), 'utf8')).join('\n');

describe('saving a crash', () => {
  it('saves while a batch is open and imports it on the next open', async () => {
    let saved: unknown;
    const store: SqliteTraceStore = openStore({ open: ({ path: file }) => {
      const { db } = openTestTraceDatabase(file);
      const run: SqliteTraceDatabase['run'] = statement => {
        if (statement.sql.includes('INTO "spans"')) {
          saved = store.fatal!.reportFatal({ crash: crash('c1'), error: new TypeError('boom') });
          throw new Error('the process ended');
        }
        return db.run(statement);
      };
      return { ...db, run };
    } });

    await open(store);

    expect(saved).toEqual({ saved: true });
    expect(waiting()).toHaveLength(1);
    await open(openStore());
    expect(await rows('SELECT crash_id, role, reason, app_version, error_type FROM crashes'))
      .toEqual([{ crash_id: 'c1', role: 'daemon', reason: 'oom', app_version: '1.0.0', error_type: 'TypeError' }]);
    expect(await rows('SELECT error_id, operation, level, message, occurred_at FROM errors'))
      .toEqual([{ error_id: 'c1', operation: 'process.crash', level: 'fatal', message: 'boom', occurred_at: 1_000 }]);
    expect(waiting()).toEqual([]);
    expect(await rows('PRAGMA user_version')).toEqual([{ user_version: 5 }]);
  });

  it('writes an owner-only file', () => {
    openStore().fatal!.reportFatal({ crash: crash('c1') });

    expect(statSync(join(`${path}.crashes`, waiting()[0]!)).mode & 0o777).toBe(0o600);
  });

  it('counts a crash once when it is imported twice, or was also queued', async () => {
    const first = openStore();
    first.recordError({ errorId: 'c1', operation: 'process.crash', message: 'queued copy', occurredAt: 900 });
    await first.flush({});
    first.fatal!.reportFatal({ crash: crash('c1') });
    const [name] = waiting();
    const text = waitingText();
    await open(openStore());
    writeFileSync(join(`${path}.crashes`, name!), text);
    await open(openStore());

    expect(await rows('SELECT message FROM errors')).toEqual([{ message: 'queued copy' }]);
    expect(await rows('SELECT crash_id FROM crashes')).toEqual([{ crash_id: 'c1' }]);
    expect(waiting()).toEqual([]);
  });

  it('counts a crash once when two importers read the same file', async () => {
    const store = openStore();
    await open(store);
    store.fatal!.reportFatal({ crash: crash('c1') });
    const records = () => readWaitingCrashes(`${path}.crashes`, () => {}).map(entry => entry.record);
    const [first, second] = [records(), records()];
    using one = openTestTraceDatabase(path);
    using two = openTestTraceDatabase(path);

    await storeCrashes(one.db, first);
    await storeCrashes(two.db, second);

    expect(await rows('SELECT count(*) AS n FROM errors')).toEqual([{ n: 1 }]);
    expect(await rows('SELECT count(*) AS n FROM crashes')).toEqual([{ n: 1 }]);
  });

  it('counts a crash once when another importer finishes while this one is starting', async () => {
    const store = openStore();
    await open(store);
    store.fatal!.reportFatal({ crash: crash('c1') });
    const directory = `${path}.crashes`;
    using one = openTestTraceDatabase(path);
    using two = openTestTraceDatabase(path);
    const transaction: SqliteTraceDatabase['transaction'] = async required => {
      await importCrashes({ db: two.db, directory, report: () => {} });
      return await one.db.transaction(required);
    };

    await importCrashes({ db: { ...one.db, transaction }, directory, report: () => {} });

    expect(await rows('SELECT count(*) AS n FROM errors')).toEqual([{ n: 1 }]);
    expect(await rows('SELECT count(*) AS n FROM crashes')).toEqual([{ n: 1 }]);
    expect(waiting()).toEqual([]);
  });

  it('does not bring back a crash cleared while an import was starting', async () => {
    const store = openStore();
    await open(store);
    store.fatal!.reportFatal({ crash: crash('c1') });
    const directory = `${path}.crashes`;
    using one = openTestTraceDatabase(path);
    const transaction: SqliteTraceDatabase['transaction'] = async required => {
      await store.clear({});
      return await one.db.transaction(required);
    };

    await importCrashes({ db: { ...one.db, transaction }, directory, report: () => {} });

    expect(await rows("SELECT name FROM sqlite_master WHERE name = 'crashes'")).toEqual([]);
    expect(await rows('SELECT error_id FROM errors')).toEqual([]);
  });

  it('keeps a crash whose trace id is bad', () => {
    expect(openStore().fatal!.reportFatal({ crash: { ...crash('c1'), traceId: 'two words' } })).toEqual({ saved: true });
    expect(JSON.parse(waitingText())).toMatchObject({ crashId: 'c1', traceId: null });
  });

  it('removes a link and a file of no known version, leaving what the link names', async () => {
    mkdirSync(`${path}.crashes`);
    const target = join(folder, 'target.json');
    writeFileSync(target, '{}');
    symlinkSync(target, join(`${path}.crashes`, 'link.json'));
    writeFileSync(join(`${path}.crashes`, 'odd.json'), '{"version":1.5}');

    await open(openStore());

    expect(waiting()).toEqual([]);
    expect(existsSync(target)).toBe(true);
  });

  it('reports and counts damaged crash files and still opens', async () => {
    mkdirSync(`${path}.crashes`);
    writeFileSync(join(`${path}.crashes`, 'bad.json'), '{"version":1,');
    writeFileSync(join(`${path}.crashes`, 'shape.json'), '{"version":1}');

    const store = openStore();
    await open(store);

    expect(waiting()).toEqual([]);
    expect(await rows('SELECT span_id FROM spans')).toEqual([{ span_id: 's1' }]);
    const diagnostic = { error: expect.objectContaining({
      code: 'sqlite_trace_crash_damaged', message: 'A saved crash record could not be imported because its file was invalid.',
    }) };
    expect(failures).toEqual([diagnostic, diagnostic]);
    expect(store.droppedWrites({})).toBe(2);
    await expect(store.storedLosses({})).resolves.toBe(2);
  });

  it('keeps only so many waiting crashes, and may rewrite one of them', () => {
    const { fatal } = openStore();
    for (let index = 0; index < 20; index += 1) expect(fatal!.reportFatal({ crash: crash(`c${index}`) })).toEqual({ saved: true });

    expect(fatal!.reportFatal({ crash: crash('c20') })).toEqual({ saved: false, errorCode: 'sqlite_trace_crash_limit' });
    expect(fatal!.reportFatal({ crash: crash('c0') })).toEqual({ saved: true });
    expect(waiting()).toHaveLength(20);
  });

  it('clears imported and waiting crashes with the rest of the recorded data', async () => {
    openStore().fatal!.reportFatal({ crash: crash('imported') });
    const store = openStore();
    await open(store);
    store.fatal!.reportFatal({ crash: crash('old', 1_000) });
    store.fatal!.reportFatal({ crash: crash('recent', 3_000) });

    await store.clear({ before: 2_000 });

    expect(await rows('SELECT crash_id FROM crashes')).toEqual([]);
    expect(waiting()).toHaveLength(1);
    expect(waitingText()).toContain('"recent"');
    await store.clear({});
    expect(waiting()).toEqual([]);
  });

  it('never throws for a value that cannot be read', () => {
    const { fatal } = openStore();
    const hostile = () => { throw new Error('unreadable'); };
    const getter = Object.defineProperty({ crash: crash('c1') }, 'error', { get: hostile }) as FatalCrashReport;
    const error = Object.defineProperties({}, { name: { get: hostile }, message: { get: hostile }, stack: { get: hostile } });
    const secrets = Object.defineProperty({ crash: crash('c3') }, 'exactSecrets', { get: hostile }) as FatalCrashReport;

    expect(fatal!.reportFatal(getter)).toEqual({ saved: true });
    expect(fatal!.reportFatal({ crash: crash('c2'), error })).toEqual({ saved: true });
    expect(fatal!.reportFatal(secrets)).toEqual({ saved: false, errorCode: null });
  });

  it('masks the message and keeps only paths inside the application', () => {
    const error = new Error('token made-up-value rejected');
    error.stack = `Error: ${error.message}\n`
      + '    at start (/Users/someone/app/src/main.js:3:5)\n'
      + '    at file:///Users/someone/app/node_modules/dep/index.js:7:1\n'
      + '    at load (/Users/someone/elsewhere/private/tool.js:9:2)';

    openStore({ appRoot: '/Users/someone/app' }).fatal!
      .reportFatal({ crash: crash('c1'), error, exactSecrets: ['made-up-value'] });

    const record = JSON.parse(waitingText());
    expect(record.locations).toEqual([
      { file: 'src/main.js', line: 3, functionName: 'start' },
      { file: 'node_modules/dep/index.js', line: 7, functionName: null },
      { file: 'tool.js', line: 9, functionName: 'load' },
    ]);
    expect(record.stack).toContain('    at start (src/main.js:3:5)');
    expect(record.message).toContain('rejected');
    expect(waitingText()).not.toContain('made-up-value');
    expect(waitingText()).not.toContain('someone');
  });

  it('keeps no message text when the store keeps only error types', async () => {
    const error = Object.assign(new Error('private words'), { code: 'ENOSPC' });
    openStore({ errorText: 'type' }).fatal!.reportFatal({ crash: crash('c1'), error });

    expect(waitingText()).not.toContain('private words');
    await open(openStore());
    expect(await rows('SELECT message, code FROM errors')).toEqual([{ message: 'Error [ENOSPC]', code: 'ENOSPC' }]);
  });

  it('does not file an unknown launch under the launch that imports it', async () => {
    openStore().fatal!.reportFatal({ crash: crash('c1') });

    await open(openStore({}, { launch: { appVersion: '2.0.0', readComputerModel: async () => 'Model-1' } }));

    expect(await rows('SELECT launch_id FROM errors')).toEqual([{ launch_id: null }]);
  });

  it('is absent for a trace held only in memory', () => {
    expect(openStore({ path: ':memory:' }).fatal).toBeUndefined();
  });
});

it('announces a queued crash once and counts a rejected signal once', async () => {
  const onCrashImported = vi.fn();
  const store = openStore({}, { onCrashImported });
  store.signals!.record(crash('queued'));
  store.signals!.record(crash('queued'));
  store.signals!.record({ get kind() { throw new Error('unavailable'); } } as never);
  await store.flush({});
  expect(onCrashImported).toHaveBeenCalledTimes(1);
  expect(store.droppedWrites({})).toBe(1);
  await store.close({});
});
