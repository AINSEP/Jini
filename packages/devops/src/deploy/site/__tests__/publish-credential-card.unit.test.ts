import assert from 'node:assert/strict';
import { expect, test, vi } from 'vitest';
import type { ToolExecutionContext } from '@jini-ai/core';
import type { SurfaceCardsPort } from '@jini-ai/core/contracts/cards';
import { buildPublishHostCredentialHandler } from '../publish-agent-tools.js';
import { readCredentialHints } from "../publish-tool-credential.js";
import { credentialTarget, storeFixture } from "../publish-credentials/__tests__/store-fixture.js";
import { resolveDefaultForPublish, resolveForPublish } from "../publish-credentials/store-resolution.js";
import { InMemoryPublishCredentialVerificationCache } from "../static-publish/verify.js";
import { assertCredentialToken, CredentialInputError } from "@jini-ai/platform/secrets/credential-token";
import { createDeployHostKit } from "../deploy-targets/host-kit.js";
import { createPublishCredential, PublishCredentialDuplicateLabelError } from "../publish-credentials/store.js";
import { PublishCredentialValidationError } from "../publish-credentials/store-validation.js";
import type { LoadedDeployTarget, DeployTargetFieldSpec } from "../deploy-targets/types.js";
import type { StaticPublishToolDeps } from '../publish-tool-deps.js';

function verifiedCardFixture({ check, fields, values = { token: 'private-token-1234' } }: {
  check: Awaited<ReturnType<NonNullable<LoadedDeployTarget['module']['verifyCredential']>>>;
  fields?: readonly DeployTargetFieldSpec[]; values?: Record<string, unknown>;
}) {
  const original = credentialTarget('host', 'vendor', fields);
  const verifyCredential = vi.fn<NonNullable<LoadedDeployTarget['module']['verifyCredential']>>(async () => check);
  const { deps: store, repo, registry } = storeFixture([{ ...original, module: { ...original.module, verifyCredential } }]);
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
