import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  appendLogLine,
  createFileLogger,
  installFatalExceptionHandlers,
  isHarmlessSocketOptionError,
  type RendererProcessGoneDetails,
} from '../logging.js';

describe('isHarmlessSocketOptionError', () => {
  it('matches the setTypeOfService EINVAL shape with an authoritative code', () => {
    const error = Object.assign(new Error('setTypeOfService EINVAL'), { code: 'EINVAL' });
    expect(isHarmlessSocketOptionError({ value: error })).toBe(true);
  });

  it('rejects a contradicting structured code even if the message contains EINVAL', () => {
    const error = Object.assign(new Error('setTypeOfService EINVAL'), { code: 'EACCES' });
    expect(isHarmlessSocketOptionError({ value: error })).toBe(false);
  });

  it('falls back to message matching when no structured code is present', () => {
    expect(isHarmlessSocketOptionError({ value: new Error('setTypeOfService EINVAL') })).toBe(true);
    expect(isHarmlessSocketOptionError({ value: new Error('some other error') })).toBe(false);
  });

  it('returns false for non-Error values', () => {
    expect(isHarmlessSocketOptionError({ value: 'boom' })).toBe(false);
  });

  it('returns false when an Error-like value has a non-string message', () => {
    // Bypass the `Error` constructor's string coercion so `message` is
    // genuinely not a string, exercising the `typeof value.message ===
    // 'string'` ternary's fallback-to-empty-string branch.
    const weird = Object.create(Error.prototype) as { message: unknown };
    weird.message = 123;
    expect(isHarmlessSocketOptionError({ value: weird })).toBe(false);
  });
});

it('observes a renderer exit without terminating the host and detaches on uninstall', async () => {
  const renderer = new EventEmitter();
  const unbindFatal = vi.fn();
  const exit = vi.fn();
  const recover = vi.fn(async () => { throw new Error('Recovery failed'); });
  const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
  const uninstall = installFatalExceptionHandlers({
    logger,
    bindFatalEvents: () => unbindFatal,
    bindRenderProcessGone: (listener: (details: RendererProcessGoneDetails) => void) => {
      renderer.on('render-process-gone', listener);
      return () => { renderer.off('render-process-gone', listener); };
    },
  }, { exit, onRenderProcessGone: recover });
  const details = { reason: 'crashed', exitCode: 1 };
  renderer.emit('render-process-gone', details);
  await expect(recover.mock.results[0]?.value).rejects.toThrow('Recovery failed');
  expect(recover).toHaveBeenCalledExactlyOnceWith(details);
  expect(exit).not.toHaveBeenCalled();
  expect(logger.error).not.toHaveBeenCalled();
  uninstall();
  expect(unbindFatal).toHaveBeenCalledOnce();
  expect(renderer.listenerCount('render-process-gone')).toBe(0);
});

describe('appendLogLine', () => {
  it('returns false when the append function throws instead of propagating', () => {
    const append = vi.fn(() => {
      throw Object.assign(new Error('too many files'), { code: 'EMFILE' });
    });
    expect(appendLogLine({ logPath: '/tmp/should-not-be-created.log', line: '{"level":"error"}\n' }, { append })).toBe(false);
    expect(append).toHaveBeenCalledWith({ path: '/tmp/should-not-be-created.log', data: '{"level":"error"}\n', encoding: 'utf8' });
  });
});

describe('createFileLogger', () => {
  let dir: string | null = null;

  afterEach(async () => {
    if (dir != null) await rm(dir, { recursive: true, force: true });
    dir = null;
  });

  it('creates the log directory at construction and reports the first later write failure', async () => {
    dir = await mkdtemp(join(tmpdir(), 'jini-desktop-host-log-'));
    const folder = join(dir, 'nested', 'logs');
    const logPath = join(folder, 'host.log');
    const out = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const logger = createFileLogger({ logPath }, { echoToConsole: false, console: out });

    expect((await stat(folder)).isDirectory()).toBe(true);
    logger.info({ message: 'first line' });
    expect(JSON.parse(await readFile(logPath, 'utf8'))).toMatchObject({ message: 'first line' });

    await rm(folder, { recursive: true });
    logger.info({ message: 'first failed write' });
    logger.warn({ message: 'second failed write' });
    expect(out.error).toHaveBeenCalledExactlyOnceWith('Log file write failed', { code: 'ENOENT' });
  });

  it('reports append failures through the diagnostics sink even when it throws', async () => {
    dir = await mkdtemp(join(tmpdir(), 'jini-desktop-host-log-'));
    const error = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    const diagnostics = vi.fn((_record: { message: string }) => { throw new Error('sink failed'); });
    const out = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const logger = createFileLogger({ logPath: join(dir, 'host.log') }, {
      echoToConsole: false, console: out, diagnostics, append: () => { throw error; },
    });

    logger.info({ message: 'first line' });
    logger.warn({ message: 'second line' });
    expect(diagnostics.mock.calls.filter(([record]) => record.message === 'Log file write failed'))
      .toEqual([[{ level: 'error', message: 'Log file write failed', meta: { code: 'ENOSPC' }, error }]]);
    expect(out.error).not.toHaveBeenCalled();
  });

  it('writes a safe diagnostic line when an untyped host supplies an unserializable message', async () => {
    dir = await mkdtemp(join(tmpdir(), 'jini-desktop-host-log-'));
    const logPath = join(dir, 'host.log');
    const logger = createFileLogger({ logPath }, { echoToConsole: false });
    const badMessage = { privatePayload: 'do not log this field', value: 1n };
    // The serializer documents a fallback for bad messages from untyped hosts.
    logger.error({ message: badMessage as unknown as string });
    logger.info({ message: 'follow-up' });
    const text = await readFile(logPath, 'utf8');
    const lines = text.trim().split('\n').map((line) => JSON.parse(line));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      level: 'error', message: 'Log message could not be serialized', meta: { serializationError: 'TypeError' },
    });
    expect(lines[1]).toMatchObject({ level: 'info', message: 'follow-up' });
    expect(text).not.toContain('do not log this field');
  });

  it('appends JSON lines to the log file', async () => {
    dir = await mkdtemp(join(tmpdir(), 'jini-desktop-host-log-'));
    const logPath = join(dir, 'host.log');
    const logger = createFileLogger({ logPath }, { echoToConsole: false });
    logger.info({ message: 'starting up' }, { meta: { pid: 123 } });
    logger.error({ message: 'boom' }, { meta: { error: new Error('bad') } });
    const contents = await readFile(logPath, 'utf8');
    const lines = contents.trim().split('\n').map((line) => JSON.parse(line));
    expect(lines[0]).toMatchObject({ level: 'info', message: 'starting up', meta: { pid: 123 } });
    expect(lines[1]).toMatchObject({ level: 'error', message: 'boom' });
    expect(lines[1].meta.error).toBe('Error');
  });

  it('omits the meta field entirely when no meta is provided', async () => {
    dir = await mkdtemp(join(tmpdir(), 'jini-desktop-host-log-'));
    const logPath = join(dir, 'host-no-meta.log');
    const logger = createFileLogger({ logPath }, { echoToConsole: false });
    logger.info({ message: 'no meta here' });
    const contents = await readFile(logPath, 'utf8');
    const line = JSON.parse(contents.trim());
    expect(line).toMatchObject({ level: 'info', message: 'no meta here' });
    expect(line.meta).toBeUndefined();
  });

  // A rejection reason can be any value, including a string that quotes a secret: only its type is written.
  it('writes only the type of a non-Error value assigned to error/reason meta keys', async () => {
    dir = await mkdtemp(join(tmpdir(), 'jini-desktop-host-log-'));
    const logPath = join(dir, 'host-non-error-reason.log');
    const logger = createFileLogger({ logPath }, { echoToConsole: false });
    logger.warn({ message: 'plain reason' }, { meta: { reason: 'just a string, not an Error' } });
    const contents = await readFile(logPath, 'utf8');
    const line = JSON.parse(contents.trim());
    expect(line.meta.reason).toBe('string');
  });

  // Meta is projected before it is written, so a cycle ends at a fixed depth instead of failing
  // the whole line.
  it('ends a circular meta at a fixed depth placeholder instead of failing the line', async () => {
    dir = await mkdtemp(join(tmpdir(), 'jini-desktop-host-log-'));
    const logPath = join(dir, 'host-circular.log');
    const logger = createFileLogger({ logPath }, { echoToConsole: false });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    logger.warn({ message: 'circular meta' }, { meta: { detail: circular } });
    const contents = await readFile(logPath, 'utf8');
    const line = JSON.parse(contents.trim());
    expect(line.level).toBe('warn');
    expect(line.meta).toEqual({ detail: { self: { self: { self: '[nested too deep]' } } } });
  });

  it('never calls a meta value\'s own toJSON: functions are written as fixed words', async () => {
    // A `toJSON` is caller-controlled code that could return or throw anything; the projection
    // writes it as `[function]` and never invokes it.
    dir = await mkdtemp(join(tmpdir(), 'jini-desktop-host-log-'));
    const logPath = join(dir, 'host-non-error-throw.log');
    const logger = createFileLogger({ logPath }, { echoToConsole: false });
    const poisoned = {
      toJSON() {
        throw 'not an Error instance';
      },
    };
    logger.warn({ message: 'poisoned meta' }, { meta: { detail: poisoned } });
    const contents = await readFile(logPath, 'utf8');
    const line = JSON.parse(contents.trim());
    expect(line.meta).toEqual({ detail: { toJSON: '[function]' } });
  });

  it('echoes to the matching console method for every level when echoToConsole defaults to true', async () => {
    dir = await mkdtemp(join(tmpdir(), 'jini-desktop-host-log-'));
    const logPath = join(dir, 'host-echo.log');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const logger = createFileLogger({ logPath });
      logger.error({ message: 'e' });
      logger.info({ message: 'i' });
      logger.warn({ message: 'w' });
      expect(errorSpy).toHaveBeenCalledWith('e', '');
      expect(infoSpy).toHaveBeenCalledWith('i', '');
      expect(warnSpy).toHaveBeenCalledWith('w', '');
    } finally {
      errorSpy.mockRestore();
      infoSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});

describe('installFatalExceptionHandlers', () => {
  function bindEvents(events: EventEmitter) {
    const bind: Parameters<typeof installFatalExceptionHandlers>[0]['bindFatalEvents'] = ({ uncaught, rejected }) => {
      events.on('uncaughtException', uncaught);
      events.on('unhandledRejection', rejected);
      return () => {
        events.removeListener('uncaughtException', uncaught);
        events.removeListener('unhandledRejection', rejected);
      };
    };
    return bind;
  }

  it('swallows a harmless uncaughtException and does not remove itself', () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const uninstall = installFatalExceptionHandlers({ logger, bindFatalEvents: bindEvents(process) });
    const listenersBefore = process.listenerCount('uncaughtException');
    const harmless = Object.assign(new Error('setTypeOfService EINVAL'), { code: 'EINVAL' });
    process.emit('uncaughtException', harmless);
    expect(logger.warn).toHaveBeenCalledWith({ message: 'swallowed harmless uncaught exception' }, { meta: { label: 'Error(EINVAL)' } });
    expect(process.listenerCount('uncaughtException')).toBe(listenersBefore);
    uninstall();
  });

  it('uninstall removes both handlers', () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const before = { unc: process.listenerCount('uncaughtException'), rej: process.listenerCount('unhandledRejection') };
    const uninstall = installFatalExceptionHandlers({ logger, bindFatalEvents: bindEvents(process) });
    expect(process.listenerCount('uncaughtException')).toBe(before.unc + 1);
    expect(process.listenerCount('unhandledRejection')).toBe(before.rej + 1);
    uninstall();
    expect(process.listenerCount('uncaughtException')).toBe(before.unc);
    expect(process.listenerCount('unhandledRejection')).toBe(before.rej);
  });

  it('swallows a harmless unhandledRejection and does not remove itself', () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const uninstall = installFatalExceptionHandlers({ logger, bindFatalEvents: bindEvents(process) });
    const listenersBefore = process.listenerCount('unhandledRejection');
    const harmless = Object.assign(new Error('setTypeOfService EINVAL'), { code: 'EINVAL' });
    process.emit('unhandledRejection', harmless, Promise.resolve());
    expect(logger.warn).toHaveBeenCalledWith({ message: 'swallowed harmless unhandled rejection' }, { meta: { label: 'Error(EINVAL)' } });
    expect(process.listenerCount('unhandledRejection')).toBe(listenersBefore);
    uninstall();
  });

  // Keeps the original #906 regression: detaching before reporting avoids recursive fatal delivery.
  it.each(['uncaughtException', 'unhandledRejection'] as const)(
    'detaches both listeners and exits once when reporting %s fails', event => {
      const events = new EventEmitter();
      const logger = {
        info: vi.fn(), warn: vi.fn(),
        error: vi.fn(() => { throw new Error('logger unavailable'); }),
      };
      const error = new Error('private fatal payload');
      const countsDuringReport: number[] = [];
      const reporter = { record: vi.fn(() => {
        countsDuringReport.push(events.listenerCount('uncaughtException'), events.listenerCount('unhandledRejection'));
        throw new Error('reporter unavailable');
      }) };
      const exit = vi.fn();
      installFatalExceptionHandlers({ logger, bindFatalEvents: bindEvents(events) }, { reporter, exit });
      events.emit(event, error);
      events.emit(event, error);
      expect(countsDuringReport).toEqual([0, 0]);
      expect(reporter.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ error }));
      expect(logger.error).toHaveBeenCalledExactlyOnceWith(
        { message: 'The desktop host stopped unexpectedly. Reopen the application. (error ERR-0000-0000-0000-0000)' },
      );
      expect(exit).toHaveBeenCalledExactlyOnceWith({ code: 1 });
    },
  );
});

// REGRESSION: fails if Logger's optional error is ignored by createFileLogger.
it('serializes the core Logger error bag alongside structured metadata', () => {
  const lines: string[] = [];
  const logger = createFileLogger({ logPath: '/unused' }, { echoToConsole: false, append: ({ data }) => { lines.push(data); } });
  for (const level of ['info', 'warn', 'error'] as const) {
    logger[level]({ message: level }, { meta: { context: 'host' }, error: new Error('detail') });
  }
  expect(lines.map(line => JSON.parse(line))).toMatchObject([
    { level: 'info', meta: { context: 'host', error: 'Error' } },
    { level: 'warn', meta: { context: 'host', error: 'Error' } },
    { level: 'error', meta: { context: 'host', error: 'Error' } },
  ]);
});

it('echoes metadata and the error bag to the injected console exactly as it writes them (class only)', () => {
  const echoed: unknown[][] = [];
  const out = { error: (...args: unknown[]) => { echoed.push(['error', ...args]); }, info: (...args: unknown[]) => { echoed.push(['info', ...args]); }, warn: (...args: unknown[]) => { echoed.push(['warn', ...args]); } };
  const lines: string[] = [];
  const logger = createFileLogger({ logPath: '/unused' }, { console: out, append: ({ data }) => { lines.push(data); } });
  const error = new Error('detail');
  for (const level of ['error', 'info', 'warn'] as const) {
    logger[level]({ message: `${level} with meta` }, { meta: { context: 'host' } });
    logger[level]({ message: `${level} with error` }, { meta: { context: 'host' }, error });
  }
  expect(echoed).toEqual([
    ['error', 'error with meta', { context: 'host' }], ['error', 'error with error', { context: 'host', error: 'Error' }],
    ['info', 'info with meta', { context: 'host' }], ['info', 'info with error', { context: 'host', error: 'Error' }],
    ['warn', 'warn with meta', { context: 'host' }], ['warn', 'warn with error', { context: 'host', error: 'Error' }],
  ]);
  expect(lines).toHaveLength(6);
});

// The default file and echo carry safe metadata only (class + approved code): a caught error's text
// or stack can quote untrusted input or a credential, and a console tee cannot protect the file write.
it('never writes or echoes an error message, stack or name, including fatal-handler meta', () => {
  const echoed: unknown[][] = [];
  const out = { error: (...args: unknown[]) => { echoed.push(args); }, info: (...args: unknown[]) => { echoed.push(args); }, warn: (...args: unknown[]) => { echoed.push(args); } };
  const lines: string[] = [];
  const logger = createFileLogger({ logPath: '/unused' }, { console: out, append: ({ data }) => { lines.push(data); } });
  const secretError = Object.assign(new RangeError('boom api_key=SECRETSECRETSECRETSECRET'), { name: 'SECRETSECRETNAME' });
  logger.error({ message: 'fatal uncaught exception' }, { meta: { error: secretError } });
  logger.warn({ message: 'fatal unhandled rejection' }, { meta: { reason: secretError } });
  logger.error({ message: 'bag' }, { error: secretError });
  expect(lines.map(line => JSON.parse(line).meta)).toEqual([{ error: 'RangeError' }, { reason: 'RangeError' }, { error: 'RangeError' }]);
  expect(echoed).toEqual([['fatal uncaught exception', { error: 'RangeError' }], ['fatal unhandled rejection', { reason: 'RangeError' }], ['bag', { error: 'RangeError' }]]);
  const written = JSON.stringify([lines, echoed]);
  for (const forbidden of ['boom', 'SECRETSECRET', 'logging.test.ts']) expect(written).not.toContain(forbidden);
});

it('hands the full record to an injected host diagnostics sink; a throwing sink never stops the file line', () => {
  const lines: string[] = [];
  const records: unknown[] = [];
  const error = new Error('boom detail');
  const logger = createFileLogger({ logPath: '/unused' }, { echoToConsole: false, append: ({ data }) => { lines.push(data); }, diagnostics: record => { records.push(record); } });
  logger.error({ message: 'stopped' }, { meta: { runId: 'run-1' }, error });
  expect(records).toEqual([{ level: 'error', message: 'stopped', meta: { runId: 'run-1' }, error }]);
  expect((records[0] as { error: unknown }).error).toBe(error);
  expect(JSON.parse(lines[0]!).meta).toEqual({ runId: 'run-1', error: 'Error' });
  const failing = createFileLogger({ logPath: '/unused' }, { echoToConsole: false, append: ({ data }) => { lines.push(data); }, diagnostics: () => { throw new Error('sink down'); } });
  expect(() => failing.warn({ message: 'kept' }, { error })).not.toThrow();
  expect(lines.some(line => JSON.parse(line).message === 'kept')).toBe(true);
});

// Nested meta is projected at every depth: an error inside `detail` is still a caught value, and its
// enumerable fields (an arbitrary `code`) must not reach the JSON file either.
it('writes nested errors as their class and opaque objects as fixed words, in the file and the echo', () => {
  const echoed: unknown[][] = [];
  const out = { error: (...args: unknown[]) => { echoed.push(args); }, info: (...args: unknown[]) => { echoed.push(args); }, warn: (...args: unknown[]) => { echoed.push(args); } };
  const lines: string[] = [];
  const logger = createFileLogger({ logPath: '/unused' }, { console: out, append: ({ data }) => { lines.push(data); } });
  const secretError = Object.assign(new RangeError('boom api_key=SECRETSECRETSECRETSECRET'), { code: 'SECRETSECRETCODE' });
  logger.error({ message: 'nested' }, { meta: { detail: { error: secretError, items: [secretError] }, opaque: new Map([['k', 'SECRETSECRETMAP']]) } });
  const expected = { detail: { error: 'RangeError', items: ['RangeError'] }, opaque: '[object]' };
  expect(JSON.parse(lines[0]!).meta).toEqual(expected);
  expect(echoed).toEqual([['nested', expected]]);
  const written = JSON.stringify([lines, echoed]);
  for (const forbidden of ['boom', 'SECRETSECRET', 'logging.test.ts']) expect(written).not.toContain(forbidden);
});

// A plain thrown object (`throw { message, stack }`) is a caught value as much as an Error is: the
// file line and the echo write fixed words for it, nested or as the whole meta.
it('writes plain error-shaped objects as fixed words, in the file and the echo', () => {
  const echoed: unknown[][] = [];
  const out = { error: (...args: unknown[]) => { echoed.push(args); }, info: (...args: unknown[]) => { echoed.push(args); }, warn: (...args: unknown[]) => { echoed.push(args); } };
  const lines: string[] = [];
  const logger = createFileLogger({ logPath: '/unused' }, { console: out, append: ({ data }) => { lines.push(data); } });
  const thrown = { message: 'boom PRIVATEVALUE', stack: 'PRIVATEVALUE at logging.test.ts' };
  logger.error({ message: 'nested' }, { meta: { detail: thrown, items: [{ message: 'PRIVATEVALUE' }] } });
  logger.error({ message: 'whole' }, { meta: thrown });
  expect(lines.map(line => JSON.parse(line).meta)).toEqual([{ detail: 'object', items: ['object'] }, { meta: 'object' }]);
  expect(JSON.stringify([lines, echoed])).not.toContain('PRIVATEVALUE');
});

// A log call sits inside a catch block: hostile meta must not throw, and the host sink still gets
// the original record.
it('contains hostile getters and proxies in meta; the file line and the host sink both still happen', () => {
  const lines: string[] = [];
  const records: unknown[] = [];
  const hostile = Object.defineProperty({}, 'detail', { enumerable: true, get() { throw new Error('getter SECRETSECRETGETTER'); } });
  const { proxy: revoked, revoke } = Proxy.revocable({}, {});
  revoke();
  const trapping = new Proxy({}, { ownKeys() { throw new Error('ownKeys SECRETSECRETKEYS'); } });
  const logger = createFileLogger({ logPath: '/unused' }, { echoToConsole: false, append: ({ data }) => { lines.push(data); }, diagnostics: record => { records.push(record); } });
  expect(() => logger.error({ message: 'hostile' }, { meta: hostile })).not.toThrow();
  expect(() => logger.error({ message: 'revoked' }, { meta: { revoked } })).not.toThrow();
  expect(() => logger.error({ message: 'keys' }, { meta: trapping })).not.toThrow();
  expect(lines.map(line => JSON.parse(line).meta)).toEqual([{ detail: '[unreadable]' }, { revoked: '[unreadable]' }, { meta: '[unreadable]' }]);
  expect(records).toHaveLength(3);
  expect((records[0] as { meta: unknown }).meta).toBe(hostile);
  expect(lines.join('')).not.toContain('SECRETSECRET');
});

it('adds a redacted error message to opted-in file logs without echoing it', () => {
  const lines: string[] = [];
  const out = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
  const logger = createFileLogger({ logPath: 'runtime.log' }, {
    console: out, append: ({ data }) => { lines.push(data); },
    fileErrorRedaction: { exactSecrets: ['fixture-value'] },
  });
  const error = Object.assign(new Error('Permission denied for fixture-value'), { code: 'EACCES' });
  logger.error({ message: 'Could not read settings' }, { error });

  expect(JSON.parse(lines[0]!).meta.error).toBe('Error(EACCES): Permission denied for [REDACTED:exact_secret]');
  expect(out.error).toHaveBeenCalledWith('Could not read settings', { error: 'Error(EACCES)' });
});
