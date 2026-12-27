import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { pinnedChecksum } from '../sql/migrations/index.js';

it.each(['0001_jini_routines_v1', '0002_jini_routine_creator_kind', '0003_jini_routine_jobs', '0004_jini_routine_ahead', '0005_jini_routine_reported_matches'])('pins %s without VACUUM', (id) => {
  const source = readFileSync(new URL(`../sql/migrations/${id}.ts`, import.meta.url), 'utf8');
  const normalized = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').replace(/\s+/g, ' ').trim();
  expect(pinnedChecksum({ id }, {})).toBe(createHash('sha256').update(normalized).digest('hex'));
  expect(source).not.toMatch(/\bVACUUM\b/i);
});

it.each(['0002_unregistered', 'constructor', '__proto__'])('rejects %s as an unpinned migration id', (id) => {
  expect(() => pinnedChecksum({ id })).toThrow(`routine migration ${id} has no pinned checksum`);
});
