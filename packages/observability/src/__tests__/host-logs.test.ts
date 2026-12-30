import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createLogBuffer, createRotatingLogFileSink, readLogFileEntries, readStructuredLogRecord } from '../log-file.js';
import { createJsonConsoleLogger, formatJsonLogRecord } from '../index.js';
import { createForwardingIncidentReporter, createLocalIncidentReporter } from '../incident-reporters.js';

const dirs: string[] = [];
const tempFile = () => {
  const dir = mkdtempSync(join(tmpdir(), 'logs-'));
  dirs.push(dir);
  return join(dir, 'server.log');
};
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const hide = ({ text }: { text: string }) => text.replaceAll('hunter2', '[hidden]');

describe('log buffer host options', () => {
  it('notifies subscribers until they leave and ignores a failing one', () => {
    const buffer = createLogBuffer();
    const seen: string[] = [];
    buffer.subscribe({ listener: () => { throw new Error('broken'); } });
    const leave = buffer.subscribe({ listener: entry => seen.push(entry.message) });
    buffer.append({ level: 'info', source: 'server', message: 'one' });
    leave();
    buffer.append({ level: 'info', source: 'server', message: 'two' });
    expect(seen).toEqual(['one']);
    expect(buffer.entries()).toHaveLength(2);
    expect(buffer.listenerFailureCount()).toBe(2);
  });

  it('cuts long messages and says by how much, only when asked', () => {
    const message = 'x'.repeat(20);
    expect(createLogBuffer().append({ level: 'info', source: 's', message }).message).toBe(message);
    expect(createLogBuffer({ maxMessageLength: 5 }).append({ level: 'info', source: 's', message }).message).toBe('xxxxx… [truncated 15 chars]');
  });

  it('uses the host redactor in place of the default one', () => {
    const message = 'mail a@example.com pass hunter2';
    expect(createLogBuffer({ redact: hide }).append({ level: 'info', source: 's', message }).message).toBe('mail a@example.com pass [hidden]');
    expect(createLogBuffer().append({ level: 'info', source: 's', message }).message).not.toContain('a@example.com');
  });

  it('decodes a structured line into fields and masks the decoded message', () => {
    const line = formatJsonLogRecord({ level: 'warn', event: 'mail.send', message: 'failed', meta: { note: 'hunter2' } });
    const entry = createLogBuffer({ decode: readStructuredLogRecord, redact: hide }).append({ level: 'warn', source: 's', message: line });
    expect(entry).toMatchObject({ event: 'mail.send', errorCode: null, message: 'failed {"note":"[hidden]"}' });
    const other = createLogBuffer({ decode: readStructuredLogRecord }).append({ level: 'error', source: 's', message: line });
    expect(other.event).toBeUndefined();
  });
});

describe('log file entries', () => {
  it('returns null without a file, then the written records with their decoded fields', () => {
    const filePath = tempFile();
    expect(readLogFileEntries({ filePath })).toBeNull();
    const sink = createRotatingLogFileSink({ filePath }, { redact: hide });
    sink.write({ entry: { seq: 1, at: '2026-01-01T00:00:00.000Z', level: 'info', source: 's', message: 'hunter2 a@example.com', event: 'console', errorCode: null } });
    expect(readLogFileEntries({ filePath })).toEqual([{
      seq: 1, at: '2026-01-01T00:00:00.000Z', level: 'info', source: 's', message: '[hidden] a@example.com', event: 'console', errorCode: null,
    }]);
  });
});

describe('createJsonConsoleLogger', () => {
  it('prints one JSON line and hands the original record to diagnostics', () => {
    const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
    const diagnostics = vi.fn(() => { throw new Error('sink'); });
    const error = new Error('private detail');
    createJsonConsoleLogger({ event: 'server.boot' }, { prefix: '[host]', diagnostics }).error({ message: 'failed' }, { error });
    const first = JSON.parse(String(printed.mock.calls[0]?.[0]));
    expect(first).toMatchObject({ level: 'error', event: 'server.boot', errorCode: null, message: '[host] failed' });
    expect(first.error).not.toContain('private detail');
    expect(diagnostics).toHaveBeenCalledWith({ level: 'error', message: '[host] failed', error });
    expect(JSON.parse(String(printed.mock.calls[1]?.[0]))).toMatchObject({ event: 'diagnostics.sink', errorCode: null });
  });

  it.each([['ECONNREFUSED', 'ECONNREFUSED'], ['SINK_DOWN', null]])(
    'writes a readable sink failure line carrying only an approved code (%s)', (code, errorCode) => {
      const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
      const diagnostics = () => { throw Object.assign(new Error('sink'), { code }); };
      createJsonConsoleLogger({ event: 'server.boot' }, { diagnostics }).error({ message: 'failed' });
      expect(readStructuredLogRecord({ message: String(printed.mock.calls[1]?.[0]), level: 'error' }))
        .toMatchObject({ event: 'diagnostics.sink', errorCode });
    });
});

describe('incident reporters', () => {
  it('mints an error id and logs locally', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reporter = createLocalIncidentReporter({ prefix: '[shell]' });
    const { errorId } = reporter.record({ error: new Error('boom'), step: 'Start', operation: 'shell.start' });
    expect(errorId).toMatch(/^ERR-/);
    expect(logged).toHaveBeenCalled();
    expect(JSON.stringify(logged.mock.calls)).not.toContain('appVersion');
  });

  it('forwards to the reporter bound at the time of the failure', () => {
    const forwarding = createForwardingIncidentReporter();
    const input = { error: new Error('boom'), step: 'Read', operation: 'host.read' };
    expect(() => forwarding.record(input)).toThrow('No incident reporter');
    const record = vi.fn(() => ({ errorId: 'ERR-1' }));
    expect(forwarding.bind({ reporter: { record } as never })).toBeUndefined();
    expect(forwarding.record(input)).toEqual({ errorId: 'ERR-1' });
    expect(record).toHaveBeenCalledWith(input, undefined);
  });

  it('forwards describe to the bound reporter and refuses one that cannot describe', () => {
    const forwarding = createForwardingIncidentReporter();
    const input = { error: new Error('boom'), step: 'Read', scope: 'host', fallback: { message: 'm', action: 'a' },
      operation: 'host.read', tracker: {} as never };
    expect(() => forwarding.describe(input)).toThrow('No incident reporter');
    forwarding.bind({ reporter: { record: () => ({ errorId: 'ERR-1' }) } });
    expect(() => forwarding.describe(input)).toThrow('cannot describe');
    const describeFailure = vi.fn(() => ({ kind: 'incident' }));
    forwarding.bind({ reporter: { record: () => ({ errorId: 'ERR-2' }), describe: describeFailure as never } });
    expect(forwarding.describe(input, { audience: 'authorized' })).toEqual({ kind: 'incident' });
    expect(describeFailure).toHaveBeenCalledWith(input, { audience: 'authorized' });
  });
});
