import assert from 'node:assert/strict';
import test from 'node:test';
import { testBundledPackage } from '../../__tests__/test-bundled-skill-plugin.mjs';

const bundle = testBundledPackage({ url: import.meta.url, name: 'operations', version: '0.1.0' });

test('operations covers delivery, telemetry and recovery', async () => {
  const { names } = await bundle();
  for (const name of ['devops-delivery', 'infrastructure-as-code', 'observability-implementation', 'incident-response', 'backup-strategy', 'disaster-recovery-planning', 'role-devops']) {
    assert.ok(names.includes(name), name);
  }
});
