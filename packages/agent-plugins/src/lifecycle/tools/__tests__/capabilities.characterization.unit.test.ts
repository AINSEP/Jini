/**
 * @file Characterization pin written green on the unmodified `../capabilities.ts` before the
 * artifacts capability became optional: a host that gives an artifact store still gets it wrapped
 * (a frozen gate-guarded writer that passes the call through and is revoked with the session).
 */
import { expect, test } from 'vitest';
import { CALL_ENDED_MESSAGE, createIssuedTokenMemories, openCapabilityGate, openCapabilitySession, REVOKED_MESSAGE, runInCapabilitySession } from '../capabilities.js';
import { fakeCapabilities } from './support.js';

test('a host artifact store is wrapped: frozen, passed through while live, revoked after', async () => {
  let live = true;
  const host = fakeCapabilities({ tokenRequests: [], requests: [] });
  const { capabilities } = openCapabilitySession({ capabilities: host, isLive: () => live, issued: createIssuedTokenMemories().forPlugin({ pluginId: 'acme-office' }), connections: [] });
  expect(capabilities.artifacts).not.toBe(host.artifacts);
  expect(Object.isFrozen(capabilities.artifacts)).toBe(true);
  expect(await capabilities.artifacts!.write({ name: 'a.csv', mediaType: 'text/csv', content: 'a' })).toEqual({ artifactRef: 'artifact:a.csv' });
  live = false;
  await expect(capabilities.artifacts!.write({ name: 'a.csv', mediaType: 'text/csv', content: 'a' })).rejects.toThrow(REVOKED_MESSAGE);
});

test('capability sessions sanitize a failed call and end exactly once before propagating the safe error', async () => {
  const { runInCapabilitySession } = await import('../capabilities.js');
  const failure = new Error('credential-bearing failure');
  const sanitized = new Error('withheld');
  const events: unknown[] = [];
  await expect(runInCapabilitySession({ session: {
    sanitize: ({ error }) => { events.push(['sanitize', error]); return sanitized; },
    end: () => { events.push('end'); },
  }, run: async () => { events.push('run'); throw failure; } })).rejects.toBe(sanitized);
  expect(events).toEqual(['run', ['sanitize', failure], 'end']);
});

test.each(['return', 'throw'] as const)('a session that finishes by %s retires retained capabilities before the caller resumes', async (completion) => {
  const gate = openCapabilityGate({ isLive: () => true, issued: new Set<string>() });
  const calls: Array<{ key: string }> = [];
  const retained = gate.guard(async (input: { key: string }) => { calls.push(input); return { allowed: true }; });
  const failure = new Error('upstream refusal');
  const pending = runInCapabilitySession({ session: gate, run: async () => {
    const result = await retained({ key: 'live-operation' });
    if (completion === 'throw') throw failure;
    return result;
  } });
  if (completion === 'throw') await expect(pending).rejects.toBe(failure);
  else await expect(pending).resolves.toEqual({ allowed: true });
  await expect(retained({ key: 'stale-operation' })).rejects.toThrow(CALL_ENDED_MESSAGE);
  expect(calls).toEqual([{ key: 'live-operation' }]);
});

test('a failing sanitizer still retires the session and propagates its failure', async () => {
  const gate = openCapabilityGate({ isLive: () => true, issued: new Set<string>() });
  const retained = gate.guard(async ({ key }: { key: string }) => key);
  expect(await retained({ key: 'live-operation' })).toBe('live-operation');
  const originalFailure = new Error('plugin failure');
  const sanitizerFailure = new Error('sanitizer failure');
  const received: unknown[] = [];
  await expect(runInCapabilitySession({ session: {
    sanitize: ({ error }) => { received.push(error); throw sanitizerFailure; }, end: gate.end,
  }, run: async () => { throw originalFailure; } })).rejects.toBe(sanitizerFailure);
  expect(received).toEqual([originalFailure]);
  await expect(retained({ key: 'stale-operation' })).rejects.toThrow(CALL_ENDED_MESSAGE);
});
