import { expect, it } from 'vitest';
import { credentialFixture } from './credential.fixture.js';
import { publishFixture } from './publish.fixture.js';

it('credential discovery lists the credential-bearing target and resolves that same target by ID', () => {
  const f = credentialFixture();
  expect(f.registry.list()).toEqual([f.target]);
  expect(f.registry.get('host')).toBe(f.target);
  expect(f.registry.get('missing')).toBeUndefined();
  expect(f.registry.list()[0]?.descriptor.credential).toMatchObject({ vendorId: 'studio-vendor', tokenField: 'apiKey' });
});

it('the publish fixture pins host time, refuses unscripted provider I/O and leaves redaction to its caller', async () => {
  const f = publishFixture();
  expect(f.kit.now?.()).toBe(0);
  await expect(f.kit.fetch('https://publish.example.test/upload', {}, { timeoutMs: 100 }))
    .rejects.toThrow('unexpected provider call');
  expect(() => f.kit.sleep(1)).toThrow('unexpected provider call');
  expect(f.deps.redactSecretShapes({ text: 'provider refused bucket studio' })).toEqual({ text: 'provider refused bucket studio' });
  expect(f.publish.mock.calls).toEqual([]);
  expect(f.rmSync.mock.calls).toEqual([]);
});
