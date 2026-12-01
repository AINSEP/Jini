import assert from 'node:assert/strict';
import { expect, test, vi } from 'vitest';
import type { ToolExecutionContext } from '@jini-ai/core';
import type { SurfaceCardsPort } from '@jini-ai/core/contracts/cards';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { buildPublishHostCredentialHandler } from '../publish-agent-tools.js';
import { readCredentialHints } from "../publish-tool-credential.js";
import { credentialTarget, storeFixture } from "../publish-credentials/__tests__/store-fixture.js";
import { resolveDefaultForPublish, resolveForPublish } from "../publish-credentials/store-resolution.js";
import { InMemoryPublishCredentialVerificationCache } from "../static-publish/verify.js";
import { assertCredentialToken, CredentialInputError } from "@jini-ai/platform/secrets/credential-token";
import { createDeployHostKit } from "../deploy-targets/host-kit.js";
import { createPublishCredential, PublishCredentialDuplicateLabelError, PublishCredentialNotFoundError } from "../publish-credentials/store.js";
import { PublishCredentialValidationError } from "../publish-credentials/store-validation.js";
import type { LoadedDeployTarget, DeployTargetFieldSpec } from "../deploy-targets/types.js";
import type { StaticPublishToolDeps } from '../publish-tool-deps.js';

function verifiedCardFixture({ check, fields, values = { token: 'private-token-1234' }, withProject = false }: {
  check: Awaited<ReturnType<NonNullable<LoadedDeployTarget['module']['verifyCredential']>>>;
  fields?: readonly DeployTargetFieldSpec[]; values?: Record<string, unknown>; withProject?: boolean;
}) {
  const original = credentialTarget('host', 'vendor', fields);
  const verifyCredential = vi.fn<NonNullable<LoadedDeployTarget['module']['verifyCredential']>>(async () => check);
  const { deps: store, repo, registry } = storeFixture([{ ...original, module: { ...original.module, verifyCredential } }], { withProject });
  const forbidden = () => { throw new Error('unexpected network access'); };
  const kit = createDeployHostKit({ fetchFn: forbidden, createReachability: forbidden, createSigV4Client: forbidden, now: () => 0, sleep: forbidden });
  const defineSecretCardTool: SurfaceCardsPort['defineSecretCardTool'] = spec => ({
    toolId: spec.toolId, secretFieldNames: () => ['token'], handler: () => async ctx => {
      const prep = await spec.prepare({ ctx });
      const saved = await spec.save({ prep, signal: ctx.signal, values });
      return spec.result({ prep, run: { status: 'saved', saved } });
    },
  });
  const deps = {
    workspaceId: 'site', vendorCredentialSetRepo: repo, credentialStorePorts: store, loadDeployTargets: async () => registry,
    siteAssistantSecretSealer: store.sealer, siteAssistantSecretKeyring: store.keyring, clock: store.clock, idGen: store.idGen,
    abortGuardedCredentialRepo: ({ store }: { store: typeof repo }) => store,
    requireToolPermission: async () => {}, authorize: async () => ({ allowed: true }), assertCredentialFreeField: store.assertCredentialFreeField,
    resolveOperatorLocale: async () => 'en', findPluginCredentialCard: async () => undefined,
    defineSecretCardTool, credentialSaveToolId: 'credential_save', credentialRowLabel: 'Connection', secretCardOptions: {},
    credentialText: ({ id }: { id: string }) => id, formatCredentialHint: () => '',
    credentialSourceStorePorts: { ...store, resolveForPublish }, publishCredentialVerificationCache: new InMemoryPublishCredentialVerificationCache(),
    verificationPorts: { assertCredentialToken, CredentialInputError, createDeployHostKit: () => kit, credentialText: ({ id }: { id: string }) => id },
  } as unknown as StaticPublishToolDeps;
  const ctx: ToolExecutionContext = { executionId: 'exec', principal: { id: 'person' }, run: { id: 'run' }, input: { target: 'host' }, signal: new AbortController().signal };
  return { deps, ctx, store, kit, verifyCredential };
}

test.each([
  [{ ok: true }, 'connected', true],
  [{ ok: false, reason: 'rejected', statusCode: 401 }, 'auth', false],
  [{ ok: false, reason: 'unreachable', statusCode: 504 }, 'timeout', false],
  [{ ok: false, reason: 'unreachable', statusCode: 503 }, 'unreachable', false],
] as const)('a submitted credential records the post-save provider verdict %j', async (check, connection, connected) => {
  const f = verifiedCardFixture({ check });
  const result = await buildPublishHostCredentialHandler({ deps: f.deps, surfaces: {} as never })(f.ctx);
  expect(result).toEqual({ saved: true, credentialId: 'key-2', providerId: 'host', connected, connection,
    tokenHint: { length: 18, last4: '1234' }, message: connection });
  expect(f.verifyCredential).toHaveBeenCalledExactlyOnceWith({ kit: f.kit, credential: { token: 'private-token-1234' } });
  expect((await resolveDefaultForPublish(f.store, { workspaceId: 'site', providerId: 'host' }))?.connection).toEqual({ providerId: 'host', token: 'private-token-1234' });
});

test('a post-save storage fault reports unreachable while retaining the connection that was saved', async () => {
  const f = verifiedCardFixture({ check: { ok: true } });
  const deps = { ...f.deps, credentialSourceStorePorts: { ...f.deps.credentialSourceStorePorts, resolveForPublish: async () => { throw new Error('private storage fault'); } } };
  expect(await buildPublishHostCredentialHandler({ deps, surfaces: {} as never })(f.ctx)).toMatchObject({ saved: true, credentialId: 'key-2', connected: false, connection: 'unreachable', message: 'unreachable' });
  expect(f.verifyCredential).not.toHaveBeenCalled();
  expect((await resolveDefaultForPublish(f.store, { workspaceId: 'site', providerId: 'host' }))?.connection.token).toBe('private-token-1234');
});

test('explicit removal of an optional secret wins over typed text while a blank token retains the saved key', async () => {
  const f = verifiedCardFixture({ check: { ok: true }, fields: [
    { name: 'token', label: 'Token', required: true }, { name: 'session', label: 'Session', required: false, secret: true },
  ], values: { token: '', session: 'must-be-discarded', 'clear-session': true } });
  const existing = await createPublishCredential(f.store, { workspaceId: 'site', label: 'Working key', connection: { providerId: 'host', token: 'original-key-9999', session: 'old-session' } });
  expect(await buildPublishHostCredentialHandler({ deps: f.deps, surfaces: {} as never })(f.ctx)).toMatchObject({ saved: true, credentialId: existing.id, connected: true, connection: 'connected' });
  expect((await resolveDefaultForPublish(f.store, { workspaceId: 'site', providerId: 'host' }))?.connection).toEqual({ providerId: 'host', token: 'original-key-9999' });
  expect(f.verifyCredential).toHaveBeenCalledExactlyOnceWith({ kit: f.kit, credential: { token: 'original-key-9999' } });
});

test('the secure-card error policy translates validation, preserves duplicate-label recovery and logs only supplied metadata', async () => {
  const f = verifiedCardFixture({ check: { ok: true } });
  const warn = vi.fn();
  const messages: Array<string | undefined> = [];
  const defineSecretCardTool: SurfaceCardsPort['defineSecretCardTool'] = (spec, options) => ({
    toolId: spec.toolId, secretFieldNames: () => ['token'], handler: () => async ctx => {
      const prep = await spec.prepare({ ctx });
      options?.logFailure?.({ toolId: spec.toolId, exchangeId: 'card-7', saved: false });
      messages.push(
        options?.safeError?.(new PublishCredentialDuplicateLabelError('Choose a different label.')),
        options?.safeError?.(new PublishCredentialValidationError('Token is required.')),
        options?.safeError?.(new Error('private database parameters')),
      );
      return spec.result({ prep, run: { status: 'cancelled' } });
    },
  });
  const deps = { ...f.deps, defineSecretCardTool, staticPublishPorts: { ...f.deps.staticPublishPorts, warn },
    translateCredentialMessage: ({ message, locale }: { message: string; locale: string }) => `${locale}: ${message}` };
  expect(await buildPublishHostCredentialHandler({ deps, surfaces: {} as never })(f.ctx)).toEqual({ saved: false, cancelled: true });
  expect({ messages }).toEqual({ messages: ['Choose a different label.', 'en: Token is required.', undefined] });
  expect(warn).toHaveBeenCalledExactlyOnceWith('{"toolId":"credential_save","exchangeId":"card-7","saved":false}');
});

test('the credential review retains the descriptor fields and host card identity', async () => {
  const descriptor = { id: 'host', label: 'Host', configFields: [], credential: { vendorId: 'vendor', tokenField: 'token',
    fields: [{ name: 'token', label: 'Token', secret: true, required: true }, { name: 'region', label: 'Region', required: false }] } };
  let form: unknown;
  const defineSecretCardTool: SurfaceCardsPort['defineSecretCardTool'] = spec => ({ toolId: spec.toolId, secretFieldNames: () => ['token'], handler: () => async ctx => {
    const prep = await spec.prepare({ ctx }); form = spec.form({ prep }); return spec.result({ prep, run: { status: 'cancelled' } });
  } });
  const deps = { workspaceId: 'ws', loadDeployTargets: async () => ({ list: () => [{ descriptor, module: {} }], get: () => ({ descriptor, module: {} }) }),
    requireToolPermission: async () => {}, authorize: async () => ({ allowed: true }), assertCredentialFreeField: () => {},
    credentialStorePorts: { selectCredentialForProvider: () => null, credentialScopes: ({ deps, workspaceId }: { deps: unknown; workspaceId: string }) => [{ deps, workspaceId, scope: 'site' }] },
    vendorCredentialSetRepo: { credentialVault: { open: () => ({ list: async () => [] }), scope: () => ({}) } },
    resolveOperatorLocale: async () => 'en', findPluginCredentialCard: async () => undefined,
    applyPluginCredentialCard: ({ form }: { form: unknown }) => form, defineSecretCardTool,
    credentialSaveToolId: 'credential_save', credentialFormApp: { appName: 'host-save', appVersion: '1' },
    credentialText: () => 'not saved', secretCardOptions: { uriHost: 'host' },
  } as unknown as StaticPublishToolDeps;
  const ctx: ToolExecutionContext = { executionId: 'exec', principal: { id: 'person' }, run: { id: 'run' }, input: { target: 'host', region: 'west' }, signal: new AbortController().signal };
  assert.deepEqual(await buildPublishHostCredentialHandler({ deps, surfaces: {} as never })(ctx), { saved: false, cancelled: true });
  assert.deepEqual(form, { title: 'Connect Host', submitLabel: 'Save connection', fields: [
    { kind: 'string', name: 'token', label: 'Token', required: true, secret: true, allowBlank: false },
    { kind: 'string', name: 'region', label: 'Region', required: false, value: 'west' },
  ], app: { appName: 'host-save', appVersion: '1' }, preferredFrameSize: ['100%', '560px'] });
});

test('credential hints refuse secret input, wrong shapes and undeclared fields before the card opens', () => {
  const { deps } = storeFixture([]);
  const inputDeps = { assertCredentialFreeField: deps.assertCredentialFreeField } as StaticPublishToolDeps;
  const descriptor = credentialTarget('host', 'vendor', [
    { name: 'token', label: 'Token', required: true },
    { name: 'otherSecret', label: 'Secondary token', required: false, secret: true },
    { name: 'region', label: 'Region', required: false },
    { name: 'bucket', label: 'Bucket', required: false },
  ]).descriptor;
  assert.deepEqual(readCredentialHints({ raw: { target: 'host', region: ' ', bucket: 'docs' }, descriptor, deps: inputDeps }), { bucket: 'docs' });
  assert.throws(() => readCredentialHints({ raw: { target: 'host', token: 'raw-secret' }, descriptor, deps: inputDeps }),
    { name: 'ToolInputError', message: "'token' is secret: the person types it into the form, never into the chat." });
  assert.throws(() => readCredentialHints({ raw: { target: 'host', otherSecret: 'raw-secret' }, descriptor, deps: inputDeps }),
    { name: 'ToolInputError', message: "'otherSecret' is secret: the person types it into the form, never into the chat." });
  assert.throws(() => readCredentialHints({ raw: { target: 'host', bucket: 123 }, descriptor, deps: inputDeps }),
    { name: 'ToolInputError', message: "'bucket' must be a string." });
  assert.throws(() => readCredentialHints({ raw: { target: 'host', region: 'https://example.test/?token=sample' }, descriptor, deps: inputDeps }),
    { name: 'CredentialInputError', message: 'Put credentials in the secret field, not in this field.' });
  assert.throws(() => readCredentialHints({ raw: { target: 'host', label: 'Build' }, descriptor, deps: inputDeps }),
    { name: 'ToolInputError', message: "'label' is not a credential field of host. It takes: token, otherSecret, region, bucket." });
});

test('a host with no credential fields accepts only its target selector and refuses opening a credential card', async () => {
  const f = verifiedCardFixture({ check: { ok: true } });
  const descriptor = { id: 'local', label: 'Local', module: 'local.mjs', configFields: [] };
  expect(readCredentialHints({ raw: { target: 'local' }, descriptor, deps: f.deps })).toEqual({});
  expect(() => readCredentialHints({ raw: { region: 'west' }, descriptor, deps: f.deps })).toThrow(
    "'region' is not a credential field of local. It takes none.");
  const target: LoadedDeployTarget = { descriptor, pluginId: 'local-plugin', module: { create: () => { throw new Error('cannot deploy'); } } };
  const deps = { ...f.deps, loadDeployTargets: async () => ({ get: () => target, list: () => [target], refusals: [] }) };
  await expect(buildPublishHostCredentialHandler({ deps, surfaces: {} as never })({ ...f.ctx, input: { target: 'local' } })).rejects.toMatchObject({
    name: 'ToolInputError', message: 'local takes no saved credential.',
  });
});

test('an explicitly empty credential schema names no accepted hint fields', () => {
  const f = verifiedCardFixture({ check: { ok: true }, fields: [] });
  const descriptor = credentialTarget('empty', 'vendor', []).descriptor;
  expect(() => readCredentialHints({ raw: { region: 'west' }, descriptor, deps: f.deps })).toThrow(
    "'region' is not a credential field of empty. It takes none.");
});

test.each([false, true])('the credential form retains declared help and secret edit policy (updating=%s)', async updating => {
  const fields: readonly DeployTargetFieldSpec[] = [
    { name: 'token', label: 'Token', required: false, help: 'Token help' },
    { name: 'session', label: 'Session', required: false, secret: true },
    { name: 'password', label: 'Password', required: true, secret: true },
    { name: 'region', label: 'Region', required: false, help: 'Region help' },
    { name: 'account', label: 'Account', required: false },
  ];
  const f = verifiedCardFixture({ check: { ok: true }, fields });
  if (updating) await createPublishCredential(f.store, { workspaceId: 'site', label: 'Existing',
    connection: { providerId: 'host', token: 'old-token', password: 'old-password' } });
  const registry = await f.deps.loadDeployTargets({ workspaceId: 'site' });
  const original = registry.get('host')!;
  const target = { ...original, descriptor: { ...original.descriptor, credential: { ...original.descriptor.credential!, help: 'Host help' } } };
  const card = { providerId: 'host', label: 'Connection', category: 'hosting', baseUrl: 'https://host.example', title: 'Plugin card', saveKind: 'publish-host' as const };
  let form: unknown;
  const applyPluginCredentialCard = vi.fn<StaticPublishToolDeps['applyPluginCredentialCard']>(({ form }) => form);
  const defineSecretCardTool: SurfaceCardsPort['defineSecretCardTool'] = spec => ({ toolId: spec.toolId, secretFieldNames: () => ['token', 'session', 'password'],
    handler: () => async ctx => { const prep = await spec.prepare({ ctx }); form = spec.form({ prep }); return spec.result({ prep, run: { status: 'cancelled' } }); } });
  const deps = { ...f.deps, defineSecretCardTool, applyPluginCredentialCard, findPluginCredentialCard: async () => card,
    loadDeployTargets: async () => ({ get: () => target, list: () => [target], refusals: [] }) };
  expect(await buildPublishHostCredentialHandler({ deps, surfaces: {} as never })({ ...f.ctx, input: { target: 'host', account: 'museum' } })).toEqual({ saved: false, cancelled: true });
  expect(form).toEqual({ title: 'Connect host', description: 'Host help', submitLabel: 'Save connection',
    fields: [
      { kind: 'string', name: 'token', label: 'Token', hint: 'Token help', required: false, secret: true, allowBlank: true },
      { kind: 'string', name: 'session', label: 'Session', required: false, secret: true, allowBlank: true },
      ...(updating ? [{ kind: 'boolean', name: 'clear-session', label: 'Remove Session', value: false,
        hint: 'Remove the saved value when this connection is saved. Leave unchecked to keep or replace it.' }] : []),
      { kind: 'string', name: 'password', label: 'Password', required: !updating, secret: true, allowBlank: updating },
      { kind: 'string', name: 'region', label: 'Region', hint: 'Region help', required: false },
      { kind: 'string', name: 'account', label: 'Account', required: false, value: 'museum' },
    ], preferredFrameSize: ['100%', '560px'] });
  expect(applyPluginCredentialCard).toHaveBeenCalledExactlyOnceWith({ card, form });
});

test('a missing post-save lookup reports unreachable while preserving the newly stored key', async () => {
  const f = verifiedCardFixture({ check: { ok: true } });
  const deps = { ...f.deps, credentialSourceStorePorts: { ...f.deps.credentialSourceStorePorts, resolveForPublish: async () => null } };
  expect(await buildPublishHostCredentialHandler({ deps, surfaces: {} as never })(f.ctx)).toEqual({
    saved: true, credentialId: 'key-2', providerId: 'host', connected: false, connection: 'unreachable',
    tokenHint: { length: 18, last4: '1234' }, message: 'unreachable',
  });
  expect(f.verifyCredential).not.toHaveBeenCalled();
  expect((await resolveDefaultForPublish(f.store, { workspaceId: 'site', providerId: 'host' }))?.connection).toEqual({ providerId: 'host', token: 'private-token-1234' });
});

test('a host that suppresses recognition hints returns null without exposing submitted values', async () => {
  const f = verifiedCardFixture({ check: { ok: true } });
  f.deps.vendorCredentialSetRepo.credentialVault!.hint = () => null;
  const result = await buildPublishHostCredentialHandler({ deps: f.deps, surfaces: {} as never })(f.ctx);
  expect(result).toEqual({ saved: true, credentialId: 'key-2', providerId: 'host', connected: true,
    connection: 'connected', tokenHint: null, message: 'connected' });
  expect((await resolveDefaultForPublish(f.store, { workspaceId: 'site', providerId: 'host' }))?.connection.token).toBe('private-token-1234');
});

test('a new project connection stays unattached and is not probed as the current site connection', async () => {
  const f = verifiedCardFixture({ check: { ok: true }, withProject: true });
  const result = await buildPublishHostCredentialHandler({ deps: f.deps, surfaces: {} as never })(f.ctx);
  expect(result).toEqual({ saved: true, credentialId: 'key-2', providerId: 'host', connected: false,
    connection: 'saved', tokenHint: { length: 18, last4: '1234' }, message: 'saved' });
  expect(f.verifyCredential).not.toHaveBeenCalled();
  expect(await f.deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: 'site' })).toEqual([]);
  expect(await f.deps.vendorCredentialSetRepo.project!.repo.findById({ workspaceId: 'project', id: 'key-2' })).toMatchObject({ id: 'key-2', isDefault: false });
});

test('a blank required companion secret keeps the saved value while replacing the token', async () => {
  const f = verifiedCardFixture({ check: { ok: true }, fields: [
    { name: 'token', label: 'Token', required: true }, { name: 'password', label: 'Password', required: true, secret: true },
  ], values: { token: 'replacement-token', password: '' } });
  const saved = await createPublishCredential(f.store, { workspaceId: 'site', label: 'Working',
    connection: { providerId: 'host', token: 'old-token', password: 'saved-password' } });
  expect(await buildPublishHostCredentialHandler({ deps: f.deps, surfaces: {} as never })(f.ctx)).toMatchObject({ saved: true, credentialId: saved.id, connection: 'connected' });
  expect(f.verifyCredential).toHaveBeenCalledExactlyOnceWith({ kit: f.kit, credential: { token: 'replacement-token', password: 'saved-password' } });
  expect((await resolveDefaultForPublish(f.store, { workspaceId: 'site', providerId: 'host' }))?.connection).toEqual({ providerId: 'host', token: 'replacement-token', password: 'saved-password' });
});

test('a valid replacement forwards the host fetch and telemetry ports to both credential probes', async () => {
  const f = verifiedCardFixture({ check: { ok: true } });
  const saved = await createPublishCredential(f.store, { workspaceId: 'site', label: 'Working', connection: { providerId: 'host', token: 'old-token' } });
  const observability = createNoopObservabilityPort({});
  const fetchFn = vi.fn<typeof fetch>(async () => { throw new Error('no network expected'); });
  const createKit = vi.fn<StaticPublishToolDeps['verificationPorts']['createDeployHostKit']>(() => f.kit);
  const deps = { ...f.deps, observability, fetchFn, verificationPorts: { ...f.deps.verificationPorts, createDeployHostKit: createKit } };
  expect(await buildPublishHostCredentialHandler({ deps, surfaces: {} as never })(f.ctx)).toMatchObject({ saved: true, credentialId: saved.id, connection: 'connected' });
  expect(createKit.mock.calls).toEqual([
    [{ fetchFn, observability, timeouts: { QUICK: 10_000, DEPLOY: 30_000, UPLOAD: 120_000 } }],
    [{ fetchFn, observability, timeouts: { QUICK: 10_000, DEPLOY: 30_000, UPLOAD: 120_000 } }],
  ]);
  expect(f.verifyCredential.mock.calls).toEqual([
    [{ kit: f.kit, credential: { token: 'private-token-1234' } }],
    [{ kit: f.kit, credential: { token: 'private-token-1234' } }],
  ]);
  expect((await resolveDefaultForPublish(f.store, { workspaceId: 'site', providerId: 'host' }))?.connection.token).toBe('private-token-1234');
  expect(fetchFn).not.toHaveBeenCalled();
});

test('a replacement remains saveable when its legacy host supplies no credential verifier', async () => {
  const f = verifiedCardFixture({ check: { ok: true } });
  const saved = await createPublishCredential(f.store, { workspaceId: 'site', label: 'Working', connection: { providerId: 'host', token: 'old-token' } });
  const registry = await f.deps.loadDeployTargets({ workspaceId: 'site' });
  const original = registry.get('host')!;
  const { verifyCredential: _verifier, ...module } = original.module;
  const target = { ...original, module };
  const deps = { ...f.deps, loadDeployTargets: async () => ({ list: () => [target], get: (id: string) => id === 'host' ? target : undefined, refusals: [] }) };
  expect(await buildPublishHostCredentialHandler({ deps, surfaces: {} as never })(f.ctx)).toMatchObject({ saved: true, credentialId: saved.id, connection: 'saved' });
  expect(f.verifyCredential).not.toHaveBeenCalled();
  expect((await resolveDefaultForPublish(f.store, { workspaceId: 'site', providerId: 'host' }))?.connection).toEqual({ providerId: 'host', token: 'private-token-1234' });
});

test('a sole non-default connection is updated rather than duplicated', async () => {
  const f = verifiedCardFixture({ check: { ok: true } });
  const saved = await createPublishCredential(f.store, { workspaceId: 'site', label: 'Sole key', isDefault: false,
    connection: { providerId: 'host', token: 'old-token' } });
  const deps = { ...f.deps, credentialStorePorts: { ...f.deps.credentialStorePorts, selectCredentialForProvider: () => null } };
  expect(await buildPublishHostCredentialHandler({ deps, surfaces: {} as never })(f.ctx)).toMatchObject({ saved: true, credentialId: saved.id, connection: 'connected' });
  expect((await resolveForPublish(f.store, { workspaceId: 'site', id: saved.id }))?.connection).toEqual({ providerId: 'host', token: 'private-token-1234' });
  expect((await f.deps.vendorCredentialSetRepo.listByWorkspace({ workspaceId: 'site' })).map(row => row.id)).toEqual([saved.id]);
});

test('multiple non-default connections create a new key without overwriting either candidate', async () => {
  const f = verifiedCardFixture({ check: { ok: true } });
  const first = await createPublishCredential(f.store, { workspaceId: 'site', label: 'First key', isDefault: false,
    connection: { providerId: 'host', token: 'first-token' } });
  const second = await createPublishCredential(f.store, { workspaceId: 'site', label: 'Second key', isDefault: false,
    connection: { providerId: 'host', token: 'second-token' } });
  const deps = { ...f.deps, credentialStorePorts: { ...f.deps.credentialStorePorts, selectCredentialForProvider: () => null } };
  expect(await buildPublishHostCredentialHandler({ deps, surfaces: {} as never })(f.ctx)).toMatchObject({ saved: true, credentialId: 'key-4', connection: 'connected' });
  expect((await resolveForPublish(f.store, { workspaceId: 'site', id: first.id }))?.connection.token).toBe('first-token');
  expect((await resolveForPublish(f.store, { workspaceId: 'site', id: second.id }))?.connection.token).toBe('second-token');
  expect((await resolveForPublish(f.store, { workspaceId: 'site', id: 'key-4' }))?.connection.token).toBe('private-token-1234');
});

test('removing the hosting plugin after inventory refuses replacement without modifying the saved key', async () => {
  const f = verifiedCardFixture({ check: { ok: true } });
  const saved = await createPublishCredential(f.store, { workspaceId: 'site', label: 'Working', connection: { providerId: 'host', token: 'old-token' } });
  const registry = await f.deps.loadDeployTargets({ workspaceId: 'site' });
  let loads = 0;
  // Admission and both metadata inventories see the installed plugin; the subsequent
  // replacement probe/write see the host after the plugin has been removed.
  const deps = { ...f.deps, loadDeployTargets: async () => ++loads <= 3 ? registry : { list: () => [], get: () => undefined, refusals: [] } };
  await expect(buildPublishHostCredentialHandler({ deps, surfaces: {} as never })(f.ctx)).rejects.toThrow(
    new PublishCredentialNotFoundError(`no publish credential '${saved.id}' in this workspace`));
  expect(f.verifyCredential).not.toHaveBeenCalled();
  expect((await resolveDefaultForPublish(f.store, { workspaceId: 'site', providerId: 'host' }))?.connection).toEqual({ providerId: 'host', token: 'old-token' });
});

test('the submitted card saves only declared fields and returns a recognition hint without the key', async () => {
  const host = credentialTarget('host', 'vendor', [
    { name: 'token', label: 'Token', required: true },
    { name: 'region', label: 'Region', required: true },
    { name: 'session', label: 'Optional secret', required: false, secret: true },
  ]);
  const { deps: store, repo, registry } = storeFixture([host]);
  const sentinel = 'private-demo-token-2701';
  const outcomes: unknown[] = [];
  const defineSecretCardTool: SurfaceCardsPort['defineSecretCardTool'] = spec => ({
    toolId: spec.toolId, secretFieldNames: () => ['token', 'session'],
    handler: () => async ctx => {
      const prep = await spec.prepare({ ctx });
      const saved = await spec.save({ prep, signal: ctx.signal, values: { token: sentinel, region: ' west ', session: '', ignored: 'do not keep' } });
      const run = { status: 'saved' as const, saved };
      outcomes.push(spec.outcome({ prep, run }));
      return spec.result({ prep, run });
    },
  });
  const deps = {
    workspaceId: 'site', vendorCredentialSetRepo: repo, credentialStorePorts: store,
    loadDeployTargets: async () => registry,
    siteAssistantSecretKeyring: store.keyring, siteAssistantSecretSealer: store.sealer, clock: store.clock, idGen: store.idGen,
    abortGuardedCredentialRepo: ({ store }: { store: typeof repo }) => store,
    credentialRowLabel: 'Connection', credentialSaveToolId: 'credential_save',
    assertCredentialFreeField: store.assertCredentialFreeField, authorize: async () => ({ allowed: true }),
    requireToolPermission: async ({ workspaceId, principalId, permission }: { workspaceId: string; principalId: string; permission: string }) =>
      assert.deepEqual({ workspaceId, principalId, permission }, { workspaceId: 'site', principalId: 'person', permission: 'deployments.credentials.write' }),
    resolveOperatorLocale: async () => 'en', findPluginCredentialCard: async () => undefined,
    applyPluginCredentialCard: ({ form }: { form: unknown }) => form, defineSecretCardTool, secretCardOptions: {},
    credentialText: ({ id }: { id: string }) => id === 'saved' ? 'Saved, not tested.' : id,
    formatCredentialHint: ({ hint }: { hint: { last4: string | null } }) => `Ends in ${hint.last4}`,
  } as unknown as StaticPublishToolDeps;
  const ctx: ToolExecutionContext = { executionId: 'exec', principal: { id: 'person' }, run: { id: 'run' }, input: { target: 'host', region: 'west' }, signal: new AbortController().signal };
  const result = await buildPublishHostCredentialHandler({ deps, surfaces: {} as never })(ctx);
  assert.deepEqual(result, {
    saved: true, credentialId: 'key-2', providerId: 'host', connected: false, connection: 'saved',
    tokenHint: { length: sentinel.length, last4: '2701' }, message: 'Ends in 2701. Saved, not tested.',
  });
  assert.deepEqual(outcomes, [{ title: 'savedTitle', state: 'success', message: 'Ends in 2701. Saved, not tested.' }]);
  assert.deepEqual((await resolveDefaultForPublish(store, { workspaceId: 'site', providerId: 'host' }))?.connection,
    { providerId: 'host', token: sentinel, region: 'west' });
});

test('expired, abandoned and invalid card submissions report distinct safe results', async () => {
  const host = credentialTarget('host', 'vendor');
  const { deps: store, repo, registry } = storeFixture([host]);
  const resultByState: unknown[] = [];
  const outcomeByState: unknown[] = [];
  const defineSecretCardTool: SurfaceCardsPort['defineSecretCardTool'] = spec => ({
    toolId: spec.toolId, secretFieldNames: () => ['token'],
    handler: () => async ctx => {
      const prep = await spec.prepare({ ctx });
      const states = [{ status: 'expired' }, { status: 'abandoned' }, { status: 'blank' }, { status: 'failed', safeMessage: 'Please use a supported token.' }] as const;
      for (const run of states) {
        resultByState.push(spec.result({ prep, run }));
        outcomeByState.push(spec.outcome({ prep, run }));
      }
      return spec.result({ prep, run: { status: 'cancelled' } });
    },
  });
  const deps = {
    workspaceId: 'site', loadDeployTargets: async () => registry, vendorCredentialSetRepo: repo, credentialStorePorts: store,
    requireToolPermission: async () => {}, authorize: async () => ({ allowed: true }), resolveOperatorLocale: async () => 'fr',
    findPluginCredentialCard: async () => undefined, defineSecretCardTool, credentialSaveToolId: 'credential_save', secretCardOptions: {},
    credentialText: ({ id, locale }: { id: string; locale: string }) => `${locale}/${id}`,
  } as unknown as StaticPublishToolDeps;
  const ctx: ToolExecutionContext = { executionId: 'exec', principal: { id: 'person' }, run: { id: 'run' }, input: { target: 'host' }, signal: new AbortController().signal };
  assert.deepEqual(await buildPublishHostCredentialHandler({ deps, surfaces: {} as never })(ctx), { saved: false, cancelled: true });
  assert.deepEqual(resultByState, [
    { saved: false, cancelled: false, reason: 'expired', note: 'The user did not respond to the credential form before it expired. Nothing was saved.' },
    { saved: false, cancelled: false, reason: 'abandoned', note: 'The credential form was closed because the run ended. Nothing was saved.' },
    { saved: false, cancelled: false, reason: 'invalid', message: 'fr/blank' },
    { saved: false, cancelled: false, reason: 'invalid', message: 'Please use a supported token.' },
  ]);
  assert.deepEqual(outcomeByState, [
    undefined, undefined,
    { title: 'fr/unreachable', state: 'failure', message: 'fr/blank' },
    { title: 'fr/unreachable', state: 'failure', message: 'Please use a supported token.' },
  ]);
  assert.deepEqual(await repo.listByWorkspace({ workspaceId: 'site' }), []);
});

test.each([
  ['rejected', 401, 'This key was refused for this purpose. Nothing was saved. The previous key was kept.'],
  ['unreachable', 504, "The service couldn't be reached. Nothing was saved. The previous key was kept."],
] as const)('a %s replacement probe leaves the existing credential usable', async (reason, statusCode, message) => {
  const original = credentialTarget('host', 'vendor', [
    { name: 'token', label: 'Token', required: true },
    { name: 'session', label: 'Session', required: false, secret: true },
  ]);
  const verifyCredential = vi.fn<NonNullable<LoadedDeployTarget['module']['verifyCredential']>>(async () => ({ ok: false, reason, statusCode }));
  const { deps: store, repo, registry, site } = storeFixture([{ ...original, module: { ...original.module, verifyCredential } }]);
  const saved = await createPublishCredential(store, { workspaceId: 'site', label: 'Live key',
    connection: { providerId: 'host', token: 'original-token-2345', session: 'original-session' } });
  const before = await site.vault.find({ workspaceId: 'site', id: saved.id });
  const forbidden = () => { throw new Error('provider probes must use the test double'); };
  const kit = createDeployHostKit({ fetchFn: forbidden, createReachability: forbidden, createSigV4Client: forbidden, now: () => 0, sleep: forbidden });
  const defineSecretCardTool: SurfaceCardsPort['defineSecretCardTool'] = spec => ({
    toolId: spec.toolId, secretFieldNames: () => ['token', 'session'],
    handler: () => async ctx => {
      const prep = await spec.prepare({ ctx });
      const form = spec.form({ prep });
      assert.deepEqual(form.fields.map(field => field.name), ['token', 'session', 'clear-session']);
      const result = await spec.save({ prep, signal: ctx.signal, values: { token: 'proposed-token', session: '' } });
      return spec.result({ prep, run: { status: 'saved', saved: result } });
    },
  });
  const deps = {
    workspaceId: 'site', vendorCredentialSetRepo: repo, credentialStorePorts: store, loadDeployTargets: async () => registry,
    siteAssistantSecretSealer: store.sealer, siteAssistantSecretKeyring: store.keyring, clock: store.clock, idGen: store.idGen,
    abortGuardedCredentialRepo: ({ store }: { store: typeof repo }) => store,
    requireToolPermission: async () => {}, authorize: async () => ({ allowed: true }), assertCredentialFreeField: store.assertCredentialFreeField,
    resolveOperatorLocale: async () => 'en', findPluginCredentialCard: async () => undefined,
    applyPluginCredentialCard: ({ form }: { form: unknown }) => form, defineSecretCardTool, credentialSaveToolId: 'credential_save',
    secretCardOptions: {}, credentialText: ({ id }: { id: string }) => id,
    verificationPorts: { assertCredentialToken, CredentialInputError, createDeployHostKit: () => kit, credentialText: ({ id }: { id: string }) => id },
  } as unknown as StaticPublishToolDeps;
  const ctx: ToolExecutionContext = { executionId: 'exec', principal: { id: 'person' }, run: { id: 'run' }, input: { target: 'host' }, signal: new AbortController().signal };
  await assert.rejects(buildPublishHostCredentialHandler({ deps, surfaces: {} as never })(ctx), error => {
    assert.ok(error instanceof PublishCredentialValidationError);
    assert.equal(error.message, message);
    return true;
  });
  assert.deepEqual(verifyCredential.mock.calls, [[{ kit, credential: { token: 'proposed-token' } }]]);
  assert.deepEqual(await site.vault.find({ workspaceId: 'site', id: saved.id }), before);
  assert.deepEqual((await resolveDefaultForPublish(store, { workspaceId: 'site', providerId: 'host' }))?.connection,
    { providerId: 'host', token: 'original-token-2345', session: 'original-session' });
});
