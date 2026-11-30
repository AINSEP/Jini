import { expect, it, vi } from 'vitest';
import { publishPreviewFor } from '../admin-publish-read.js';
import { missingRequiredFieldMessage, planStaticPublish, readStaticPublishConfig, unknownTargetMessage } from '../adapter-plan.js';
import { publishFixture } from './publish.fixture.js';

function previewFixture(_required: Record<string, never>, _optional = {}) {
  const f = publishFixture();
  const inspectStaticPublish = vi.fn(async () => ({}));
  const read = publishPreviewFor({ context: {
    credentialSource: f.deps.credentialSource,
    deps: {
      workspaceId: f.input.workspaceId, loadDeployTargets: f.loadDeployTargets, refusal: f.warn,
      unknownTargetMessage, readStaticPublishConfig, missingRequiredFieldMessage, planStaticPublish, inspectStaticPublish,
    },
  } });
  return { ...f, read, inspectStaticPublish };
}

it.each(['', '  ', '\t\n'])('J-O25: reports an invalid plan before a blank credential selection (%j)', async credentialId => {
  const f = previewFixture({});

  await expect(f.read({ query: { target: 'host', bucket: 'bad', credentialId } })).resolves.toEqual({
    ok: true, value: {
      target: 'host', valid: false, validationError: 'Bucket is invalid', basePath: null,
      credentialsConfigured: true, credentialGuidance: null, providerInspection: undefined,
    },
  });
  expect(f.isConfigured).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'workspace-7', target: 'host' });
  expect(f.inspectStaticPublish).not.toHaveBeenCalled();
  expect(f.resolve).not.toHaveBeenCalled();
});

it('J-O25: preserves a valid credential selection and its readiness when the plan is invalid', async () => {
  const f = previewFixture({});
  f.isConfigured.mockResolvedValue({ configured: false, reason: 'Selected connection is unavailable' });

  await expect(f.read({ query: { target: 'host', bucket: 'bad', credentialId: ' chosen ' } })).resolves.toEqual({
    ok: true, value: {
      target: 'host', valid: false, validationError: 'Bucket is invalid', basePath: null,
      credentialsConfigured: false, credentialGuidance: 'Selected connection is unavailable', providerInspection: undefined,
    },
  });
  expect(f.isConfigured).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'workspace-7', target: 'host', credentialId: ' chosen ' });
  expect(f.inspectStaticPublish).not.toHaveBeenCalled();
  expect(f.resolve).not.toHaveBeenCalled();
});

it.each(['', '  ', '\t\n'])('J-O25: still rejects a blank credential selection for a valid plan (%j)', async credentialId => {
  const f = previewFixture({});

  await expect(f.read({ query: { target: 'host', bucket: 'studio', credentialId } })).rejects.toThrow(
    'credentialId must be a non-empty string naming the selected connection. Reload and choose it again.',
  );
  expect(f.isConfigured).not.toHaveBeenCalled();
  expect(f.inspectStaticPublish).not.toHaveBeenCalled();
  expect(f.resolve).not.toHaveBeenCalled();
});
