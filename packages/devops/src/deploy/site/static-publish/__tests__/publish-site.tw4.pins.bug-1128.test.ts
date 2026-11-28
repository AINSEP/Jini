import { expect, it, vi } from 'vitest';
import { publishPreviewFor, type describePublishTargets } from '../admin-publish-read.js';
import { createDbPublishCredentialSource, type DbPublishCredentialSourceDeps } from '../credentials.js';

it('BUG J-B48: a chosen ready connection can be previewed without a default connection', async () => {
  const registry = {
    refusals: [], list: () => [], get: (id: string) => id === 'target' ? {} : undefined,
  } as unknown as Parameters<typeof describePublishTargets>[0]['registry'];
  const storePorts: Pick<DbPublishCredentialSourceDeps, 'hasDefaultForPublish' | 'resolveDefaultForPublish' | 'resolveForPublish'> = {
    hasDefaultForPublish: async (_deps, { workspaceId, providerId, id }) =>
      workspaceId === 'site' && providerId === 'target' && id === 'chosen' ? { id: 'chosen', revision: 3 } : null,
    resolveDefaultForPublish: async () => { throw new Error('unexpected secret read'); },
    resolveForPublish: async () => { throw new Error('unexpected secret read'); },
  };
  const credentialSource = createDbPublishCredentialSource(storePorts as unknown as DbPublishCredentialSourceDeps);
  const inspection = { targetId: 'target', resourceName: 'Chosen project', hostingChanges: [] };
  const inspectStaticPublish = vi.fn(async ({ input }: { input: { credentialId?: string } }) => {
    if (input.credentialId !== 'chosen') throw new Error('wrong inspection credential');
    return { inspection };
  });
  const read = publishPreviewFor({ context: { credentialSource, deps: {
    workspaceId: 'site', loadDeployTargets: async () => registry, refusal: () => {},
    unknownTargetMessage: () => 'unknown', readStaticPublishConfig: () => ({ ok: true, config: { target: 'target' } }),
    missingRequiredFieldMessage: () => null, planStaticPublish: () => ({ ok: true }), inspectStaticPublish,
  } } });

  expect(await read({ query: { target: 'target', projectName: 'project', credentialId: 'chosen' } })).toEqual({
    ok: true, value: { target: 'target', valid: true, validationError: null, basePath: null,
      credentialsConfigured: true, credentialGuidance: null, providerInspection: inspection },
  });
});
