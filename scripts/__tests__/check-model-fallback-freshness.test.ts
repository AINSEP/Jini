import { staticDef } from './static-model-fixture.js';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { checkModelFallbackFreshness } from '../check-model-fallback-freshness.js';

it('guards Antigravity against newly reported models missing from its fallback', async () => {
  expect(staticDef.fallbackModels.map(model => model.id)).not.toContain('gemini-next-argon-high');
  const violations = await checkModelFallbackFreshness({
    guarded: [{ agentId: 'antigravity', file: 'defs/antigravity/index.ts', liveSource: 'antigravity-catalog',
      modulePath: fileURLToPath(new URL('./static-model-fixture.ts', import.meta.url)), exportName: 'staticDef' }],
    now: new Date('2026-10-18T00:00:00Z'),
    probeLive: async target => target.agentId === 'antigravity'
      ? { kind: 'ids', ids: ['gemini-next-argon-high'] }
      : { kind: 'skipped', reason: 'Unrelated fixture' },
    report: () => {},
  });
  expect(violations.some(violation => violation.reason.includes('could not load the def module'))).toBe(false);
  expect(violations.some(violation => violation.file.endsWith('/antigravity/index.ts')
    && violation.reason.includes('gemini-next-argon-high'))).toBe(true);
});

it('checks every live definition for a default-only cold start', async () => {
  const reports: string[] = [];
  expect(await checkModelFallbackFreshness({ report: line => reports.push(line) })).toEqual([]);
  expect(reports).toHaveLength(9);
});
