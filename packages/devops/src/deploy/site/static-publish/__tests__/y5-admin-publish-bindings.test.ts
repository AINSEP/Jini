import { describe, expect, it, vi } from "vitest";
import { createAdminPublishRead, publishTargetsFor } from "../admin-publish-read.js";
import { missingRequiredFieldMessage, planStaticPublish, readStaticPublishConfig, unknownTargetMessage } from '../adapter.js';
import { publishFixture } from './publish.fixture.js';

function adminFixture(_required: Record<string, never>) {
  const f = publishFixture();
  const refusal = vi.fn();
  const inspectStaticPublish = vi.fn<Parameters<typeof createAdminPublishRead>[0]['deps']['inspectStaticPublish']>()
    .mockResolvedValue({ inspection: { resourceName: 'studio', targetId: 'host', hostingChanges: [] } });
  const deps = { workspaceId: f.input.workspaceId, loadDeployTargets: f.loadDeployTargets, refusal,
    missingRequiredFieldMessage, planStaticPublish, readStaticPublishConfig, unknownTargetMessage, inspectStaticPublish };
  return { ...f, deps, refusal, inspectStaticPublish, read: createAdminPublishRead({ deps, credentialSource: f.deps.credentialSource }) };
}

describe("admin publish bindings", () => {
  it("keeps registry refusal logging and public target projection in the read owner", async () => {
    const refusal = vi.fn();
    const targets = publishTargetsFor({ deps: { workspaceId: "ws", loadDeployTargets: async () => ({ refusals: ["module unavailable"], list: () => [], get: () => undefined }), refusal } as unknown as Parameters<typeof publishTargetsFor>[0]["deps"] });
    expect(await targets()).toEqual([]);
    expect(refusal).toHaveBeenCalledWith("module unavailable");
  });
});

it('binds config reads to the workspace and logs registry refusals without exposing them', async () => {
  const f = adminFixture({});
  f.loadDeployTargets.mockResolvedValue({ ...f.registry, refusals: ['private module path'] });
  expect(await f.read.readTargetConfig({ targetId: 'host', raw: { bucket: 'studio' }, blankAsAbsent: false }))
    .toEqual({ ok: true, registry: { ...f.registry, refusals: ['private module path'] }, target: f.target, config: { target: 'host', bucket: 'studio' } });
  expect(f.loadDeployTargets).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'workspace-7' });
  expect(f.refusal).toHaveBeenCalledExactlyOnceWith('private module path');
  expect(await f.read.readTargetConfig({ targetId: 'host', raw: { bucket: 42 }, blankAsAbsent: false }))
    .toEqual({ ok: false, error: "'bucket' must be a string" });
  expect(await f.read.readTargetConfig({ targetId: 'retired', raw: {}, blankAsAbsent: false }))
    .toEqual({ ok: false, error: "publish target 'retired' is not available; choose one of: host" });
});

it('returns malformed preview errors without asking credential readiness or the provider', async () => {
  const f = adminFixture({});
  expect(await f.read.publishPreview({ query: { target: 'host' } }))
    .toEqual({ ok: false, error: "'bucket' (non-empty string) is required for target 'host'" });
  expect(f.isConfigured).not.toHaveBeenCalled();
  expect(f.inspectStaticPublish).not.toHaveBeenCalled();
});

it('uses the chosen credential for readiness and authenticated preview through the bound reader', async () => {
  const f = adminFixture({});
  const query = Object.freeze({ target: 'host', bucket: 'studio', projectName: 'Studio', credentialId: 'chosen' });
  expect(await f.read.publishPreview({ query })).toEqual({ ok: true, value: {
    target: 'host', valid: true, validationError: null, basePath: '/docs', credentialsConfigured: true,
    credentialGuidance: null, providerInspection: { resourceName: 'studio', targetId: 'host', hostingChanges: [] },
  } });
  expect(f.isConfigured).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'workspace-7', target: 'host', credentialId: 'chosen' });
  expect(f.inspectStaticPublish).toHaveBeenCalledExactlyOnceWith({ input: {
    workspaceId: 'workspace-7', config: { target: 'host', bucket: 'studio' }, projectName: 'Studio', credentialId: 'chosen',
  } });
});

it('omits absent credential guidance fields and includes all explicitly empty public copy', async () => {
  const f = adminFixture({});
  const fields = [{ name: 'token', label: 'Token', required: true, secret: true as const }];
  const minimal = { ...f.target, descriptor: { ...f.target.descriptor, credential: { vendorId: 'private-vendor', tokenField: 'token', fields } } };
  const full = { ...minimal, module: { ...minimal.module, defaultForNewDestination: true,
    preview: async () => ({ resourceName: 'studio', targetId: 'full', hostingChanges: [] }) }, descriptor: { ...minimal.descriptor, id: 'full',
    projectName: { label: 'Site', help: 'Public name' }, i18n: { es: { Site: 'Sitio' } }, credential: {
    ...minimal.descriptor.credential, vendorLabel: '', help: '', userHelp: '', tokenPageUrl: '',
  } } };
  const registry = { ...f.registry, list: () => [minimal, full] };
  const targets = publishTargetsFor({ deps: { ...f.deps, loadDeployTargets: async () => registry } });
  const common = { label: 'Studio host', defaultForNewDestination: false, authenticatedPreview: false, configFields: f.target.descriptor.configFields };
  expect(await targets()).toEqual([
    { ...common, id: 'host', credential: { tokenField: 'token', fields } },
    { ...common, id: 'full', defaultForNewDestination: true, authenticatedPreview: true,
      projectName: { label: 'Site', help: 'Public name' }, i18n: { es: { Site: 'Sitio' } },
      credential: { tokenField: 'token', fields, vendorLabel: '', help: '', userHelp: '', tokenPageUrl: '' } },
  ]);
  expect(f.refusal).not.toHaveBeenCalled();
});
