import assert from 'node:assert/strict';
import test from 'node:test';
import { testBundledPackage } from '../../__tests__/test-bundled-skill-plugin.mjs';

const bundle = testBundledPackage({ url: import.meta.url, name: 'database', version: '0.1.0' });

test('database engineering does not shadow the hosted connector', async () => {
  const { names } = await bundle();
  for (const name of ['postgresql', 'sql-data-modeling', 'data-engineering', 'role-database', 'supabase-engineering', 'supabase-upstream', 'supabase-postgres-best-practices']) {
    assert.ok(names.includes(name), name);
  }
  assert.ok(!names.includes('supabase'));
});
