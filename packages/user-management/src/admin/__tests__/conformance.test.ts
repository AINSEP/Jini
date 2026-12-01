import { expect, it } from 'vitest';
import { createMemoryRolesApi } from './fixtures/memory.js';
import { runRolesApiConformance } from './fixtures/conformance.js';
it('memory satisfies the roles port conformance contract', async () => {
    const result = await runRolesApiConformance({ api: createMemoryRolesApi({ workspaceId: 'w' }, { permissions: ['role.manage', 'content.read'] }) });
    expect(result.failed).toEqual([]);
    expect(result.passed.length).toBeGreaterThanOrEqual(12);
});
