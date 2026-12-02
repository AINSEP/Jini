/**
 * @file Characterization pin written green on the unmodified `../capabilities.ts` before the
 * artifacts capability became optional: a host that gives an artifact store still gets it wrapped
 * (a frozen gate-guarded writer that passes the call through and is revoked with the session).
 */
import { expect, test } from 'vitest';
import { createIssuedTokenMemories, openCapabilityGate, openCapabilitySession, REVOKED_MESSAGE, runInCapabilitySession } from '../capabilities.js';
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

test('a fulfilled invocation returns its value and revokes retained capabilities before resolving', async () => {
  const gate = openCapabilityGate({ isLive: () => true, issued: createIssuedTokenMemories().forPlugin({ pluginId: 'reports' }) });
  const retained = gate.guard(async () => 'live result');
  await expect(runInCapabilitySession({ session: gate, run: retained }, {})).resolves.toBe('live result');
  await expect(retained()).rejects.toThrow('This plugin call already finished or was stopped; capabilities kept from it no longer work. Use the capabilities of the current call.');
});

test('a failed invocation sanitizes issued credentials and revokes retained capabilities before rejecting', async () => {
  const gate = openCapabilityGate({ isLive: () => true, issued: createIssuedTokenMemories().forPlugin({ pluginId: 'reports' }) });
  gate.noteToken({ token: 'secret-credential-for-reports' });
  const retained = gate.guard(async () => 'still live');
  const failure = new Error('provider echoed secret-credential-for-reports');
  await expect(runInCapabilitySession({ session: gate, run: async () => { throw failure; } }))
    .rejects.toEqual(new Error('The plugin tool failed and its error was withheld because it contained a connection credential.'));
  await expect(retained()).rejects.toThrow('This plugin call already finished or was stopped; capabilities kept from it no longer work. Use the capabilities of the current call.');
});
