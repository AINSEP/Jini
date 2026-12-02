import { expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@jini-ai/core";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import type { SurfaceCardsPort, SecretCardForm } from "@jini-ai/core/contracts/cards";
import type { StaticPublishToolDeps } from "../publish-tool-deps.js";
import type { LoadedDeployTarget } from "../deploy-targets/types.js";
import { buildPublishHostCredentialHandler, readCredentialHints } from "../publish-tool-credential.js";
import { credentialTarget, storeFixture } from "../publish-credentials/__tests__/store-fixture.js";
import { createPublishCredential, PublishCredentialDuplicateLabelError } from "../publish-credentials/store.js";
import { resolveForPublish } from "../publish-credentials/store-resolution.js";
import { PublishCredentialValidationError } from "../publish-credentials/store-validation.js";
import { assertCredentialToken, CredentialInputError } from "@jini-ai/platform/secrets/credential-token";
import { InMemoryPublishCredentialVerificationCache } from "../static-publish/verify.js";
import { createDeployHostKit } from "../deploy-targets/host-kit.js";

function cardFixture({ target = credentialTarget("host", "vendor"), values = { token: "submitted-token-9876" }, withProject = false }: {
  target?: LoadedDeployTarget; values?: Readonly<Record<string, unknown>>; withProject?: boolean;
}) {
  const f = storeFixture([target], { withProject });
  const forbidden = () => { throw new Error("unexpected network operation"); };
  const kit = createDeployHostKit({ fetchFn: forbidden, createReachability: forbidden, createSigV4Client: forbidden, now: () => 0, sleep: forbidden });
  const forms: SecretCardForm[] = [];
  const outcomes: unknown[] = [];
  let cardOptions: Parameters<SurfaceCardsPort["defineSecretCardTool"]>[1];
  const defineSecretCardTool: SurfaceCardsPort["defineSecretCardTool"] = (spec, options) => {
    cardOptions = options;
    return { toolId: spec.toolId, secretFieldNames: prep => spec.form({ prep }).fields.filter(field => field.secret).map(field => field.name), handler: () => async ctx => {
      const prep = await spec.prepare({ ctx }); forms.push(spec.form({ prep }));
      const saved = await spec.save({ prep, values, signal: ctx.signal });
      const run = { status: "saved" as const, saved };
      outcomes.push(spec.outcome({ prep, run })); return spec.result({ prep, run });
    } };
  };
  const cache = new InMemoryPublishCredentialVerificationCache();
  const createKit = vi.fn<StaticPublishToolDeps["verificationPorts"]["createDeployHostKit"]>(() => kit);
  const warn = vi.fn();
  const deps = { workspaceId: "site", vendorCredentialSetRepo: f.repo, credentialStorePorts: f.deps,
    credentialSourceStorePorts: { resolveForPublish: (_ports: unknown, input: Parameters<typeof resolveForPublish>[1]) => resolveForPublish(f.deps, input) },
    loadDeployTargets: f.deps.loadDeployTargets, siteAssistantSecretSealer: f.deps.sealer, siteAssistantSecretKeyring: f.deps.keyring,
    clock: f.deps.clock, idGen: f.deps.idGen, abortGuardedCredentialRepo: ({ store }: { store: typeof f.repo }) => store,
    authorize: async () => ({ allowed: true }), requireToolPermission: async () => {}, assertCredentialFreeField: f.deps.assertCredentialFreeField,
    credentialSaveToolId: "credential_save", credentialRowLabel: "Connection", resolveOperatorLocale: async () => "en",
    findPluginCredentialCard: async () => undefined, applyPluginCredentialCard: ({ form }: { form: SecretCardForm }) => form,
    defineSecretCardTool, secretCardOptions: {}, formatCredentialHint: () => "Ends in 9876", credentialText: ({ id }: { id: string }) => id,
    translateCredentialMessage: ({ message, locale }: { message: string; locale: string }) => `${locale}: ${message}`,
    publishCredentialVerificationCache: cache, staticPublishPorts: { warn },
    verificationPorts: { assertCredentialToken, CredentialInputError, createDeployHostKit: createKit, credentialText: ({ id }: { id: string }) => id },
  } as unknown as StaticPublishToolDeps;
  const ctx: ToolExecutionContext = { executionId: "save", principal: { id: "person" }, run: { id: "run" }, input: { target: "host" }, signal: new AbortController().signal };
  return { ...f, toolDeps: deps, ctx, forms, outcomes, cache, kit, createKit, warn, options: () => cardOptions };
}

it.each([
  { label: "accepted", check: { ok: true }, connection: "connected", connected: true },
  { label: "rejected", check: { ok: false, reason: "rejected", statusCode: 401 }, connection: "auth", connected: false },
  { label: "timeout", check: { ok: false, reason: "unreachable", statusCode: 504 }, connection: "timeout", connected: false },
  { label: "offline", check: { ok: false, reason: "unreachable", statusCode: 503 }, connection: "unreachable", connected: false },
] satisfies ReadonlyArray<{ label: string; check: Awaited<ReturnType<NonNullable<LoadedDeployTarget["module"]["verifyCredential"]>>>; connection: string; connected: boolean }>)
("a newly saved $label key reports the actual post-save connection state", async ({ check, connection, connected }) => {
  const target = credentialTarget("host", "vendor");
  const verifyCredential = vi.fn<NonNullable<LoadedDeployTarget["module"]["verifyCredential"]>>(async () => check);
  const f = cardFixture({ target: { ...target, module: { ...target.module, verifyCredential } } });
  const result = await buildPublishHostCredentialHandler({ deps: f.toolDeps, surfaces: {} as never })(f.ctx);
  expect(result).toEqual({ saved: true, credentialId: "key-2", providerId: "host", connected, connection,
    tokenHint: { length: 20, last4: "9876" }, message: `Ends in 9876. ${connection}` });
  expect(verifyCredential).toHaveBeenCalledExactlyOnceWith({ kit: f.kit, credential: { token: "submitted-token-9876" } });
  expect(f.cache.get({ workspaceId: "site", target: "host", basis: { id: "key-2", revision: 1 } })).toMatchObject({
    status: check.ok ? "valid" : check.reason === "rejected" ? "invalid" : "unreachable", checkedAt: "1970-01-01T00:00:00.000Z",
  });
  expect((await resolveForPublish(f.deps, { workspaceId: "site", id: "key-2" }))?.connection).toEqual({ providerId: "host", token: "submitted-token-9876" });
});

it.each(["absent", "throws"] as const)("a %s post-save credential read retains a successful save with a safe connection status", async mode => {
  const target = credentialTarget("host", "vendor");
  const verifyCredential = vi.fn<NonNullable<LoadedDeployTarget["module"]["verifyCredential"]>>(async () => ({ ok: true }));
  const f = cardFixture({ target: { ...target, module: { ...target.module, verifyCredential } } });
  const resolve = vi.fn<StaticPublishToolDeps["credentialSourceStorePorts"]["resolveForPublish"]>(async () => {
    if (mode === "throws") throw new Error("private decrypt diagnostic");
    return null;
  });
  const deps = { ...f.toolDeps, credentialSourceStorePorts: { ...f.toolDeps.credentialSourceStorePorts, resolveForPublish: resolve }, formatCredentialHint: () => "" };
  expect(await buildPublishHostCredentialHandler({ deps, surfaces: {} as never })(f.ctx)).toMatchObject({
    saved: true, connected: false, connection: "unreachable", message: "unreachable",
  });
  expect(verifyCredential).not.toHaveBeenCalled();
  expect((await resolveForPublish(f.deps, { workspaceId: "site", id: "key-2" }))?.connection.token).toBe("submitted-token-9876");
});

it("blank required secrets retain the key while explicit removal clears the optional secret", async () => {
  const host = credentialTarget("host", "vendor", [
    { name: "token", label: "Token", required: true },
    { name: "session", label: "Session", required: false, secret: true, help: "Extra authentication" },
    { name: "region", label: "Region", required: false, help: "Choose a region" },
  ]);
  const verifyCredential = vi.fn<NonNullable<LoadedDeployTarget["module"]["verifyCredential"]>>(async () => ({ ok: true }));
  const f = cardFixture({ target: { ...host, descriptor: { ...host.descriptor, credential: { ...host.descriptor.credential!, help: "Connect securely" } },
    module: { ...host.module, verifyCredential } }, values: { token: "", session: "discard-this", "clear-session": true, region: "east" } });
  await createPublishCredential(f.deps, { workspaceId: "site", label: "Team", connection: { providerId: "host", token: "original-token-9876", session: "old-session", region: "west" } });
  expect(await buildPublishHostCredentialHandler({ deps: f.toolDeps, surfaces: {} as never })(f.ctx)).toMatchObject({ saved: true, credentialId: "key-1", connected: true });
  expect(f.forms[0]).toEqual({ title: "Connect host", description: "Connect securely", submitLabel: "Save connection", preferredFrameSize: ["100%", "560px"], fields: [
    { kind: "string", name: "token", label: "Token", required: false, secret: true, allowBlank: true },
    { kind: "string", name: "session", label: "Session", hint: "Extra authentication", required: false, secret: true, allowBlank: true },
    { kind: "boolean", name: "clear-session", label: "Remove Session", value: false, hint: "Remove the saved value when this connection is saved. Leave unchecked to keep or replace it." },
    { kind: "string", name: "region", label: "Region", hint: "Choose a region", required: false },
  ] });
  expect(verifyCredential).toHaveBeenCalledExactlyOnceWith({ kit: f.kit, credential: { token: "original-token-9876", region: "east" } });
  expect((await resolveForPublish(f.deps, { workspaceId: "site", id: "key-1" }))?.connection).toEqual({ providerId: "host", token: "original-token-9876", region: "east" });
});

it("a verified replacement updates the existing key instead of creating another row", async () => {
  const host = credentialTarget("host", "vendor");
  const verifyCredential = vi.fn<NonNullable<LoadedDeployTarget["module"]["verifyCredential"]>>(async () => ({ ok: true }));
  const f = cardFixture({ target: { ...host, module: { ...host.module, verifyCredential } } });
  await createPublishCredential(f.deps, { workspaceId: "site", label: "Team", connection: { providerId: "host", token: "old-token-1234" } });
  const fetchFn = vi.fn<typeof fetch>(async () => { throw new Error("provider owns its transport"); });
  const observability = createNoopObservabilityPort({});
  const deps = { ...f.toolDeps, fetchFn, observability };
  expect(await buildPublishHostCredentialHandler({ deps, surfaces: {} as never })(f.ctx)).toMatchObject({ saved: true, credentialId: "key-1", connected: true });
  expect(f.createKit.mock.calls).toEqual(Array.from({ length: 2 }, () => [{ fetchFn, observability, timeouts: { QUICK: 10_000, DEPLOY: 30_000, UPLOAD: 120_000 } }]));
  expect(verifyCredential.mock.calls).toEqual(Array.from({ length: 2 }, () => [{ kit: f.kit, credential: { token: "submitted-token-9876" } }]));
  expect((await resolveForPublish(f.deps, { workspaceId: "site", id: "key-1" }))?.connection.token).toBe("submitted-token-9876");
  expect((await f.repo.listByWorkspace({ workspaceId: "site" })).map(row => row.id)).toEqual(["key-1"]);
});

it("a new project key remains unverified and non-default until attached to this site", async () => {
  const host = credentialTarget("host", "vendor");
  const verifyCredential = vi.fn<NonNullable<LoadedDeployTarget["module"]["verifyCredential"]>>(async () => ({ ok: true }));
  const f = cardFixture({ withProject: true, target: { ...host, module: { ...host.module, verifyCredential } } });
  expect(await buildPublishHostCredentialHandler({ deps: f.toolDeps, surfaces: {} as never })(f.ctx)).toMatchObject({ saved: true, credentialId: "key-2", connection: "saved", connected: false });
  expect(await f.project.vault.find({ workspaceId: "project", id: "key-2" })).toMatchObject({ isDefault: false });
  expect(await f.site.vault.find({ workspaceId: "site", id: "key-2" })).toBeNull();
  expect(verifyCredential).not.toHaveBeenCalled();
});

it("card errors translate validation, preserve duplicate copy and log only supplied metadata", async () => {
  const f = cardFixture({});
  await buildPublishHostCredentialHandler({ deps: f.toolDeps, surfaces: {} as never })(f.ctx);
  const options = f.options();
  expect(options?.safeError?.(new PublishCredentialDuplicateLabelError("Choose another label"))).toBe("Choose another label");
  expect(options?.safeError?.(new PublishCredentialValidationError("Token is required"))).toBe("en: Token is required");
  expect(options?.safeError?.(new Error("internal diagnostic"))).toBeUndefined();
  options?.logFailure?.({ toolId: "credential_save", exchangeId: "exchange-9", saved: false });
  expect(f.warn).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ toolId: "credential_save", exchangeId: "exchange-9", saved: false }));
});

it("hosts without credential fields refuse unknown hints and cannot open a key card", async () => {
  const host = credentialTarget("host", "vendor");
  const { credential: _credential, ...descriptor } = host.descriptor;
  const f = cardFixture({ target: { ...host, descriptor } });
  expect(() => readCredentialHints({ raw: { target: "host", region: "west" }, descriptor, deps: f.toolDeps })).toThrow("'region' is not a credential field of host. It takes none.");
  await expect(buildPublishHostCredentialHandler({ deps: f.toolDeps, surfaces: {} as never })(f.ctx)).rejects.toThrow("host takes no saved credential.");
  expect(f.forms).toEqual([]);
});

it.each([1, 2])("a card with %s non-default candidates replaces only an unambiguous key", async count => {
  const f = cardFixture({});
  for (let index = 0; index < count; index++) await createPublishCredential(f.deps, { workspaceId: "site", label: `Team ${index}`, isDefault: false,
    connection: { providerId: "host", token: `original-token-${index}` } });
  const result = await buildPublishHostCredentialHandler({ deps: f.toolDeps, surfaces: {} as never })(f.ctx);
  const expectedId = count === 1 ? "key-1" : "key-4";
  expect(result).toMatchObject({ saved: true, credentialId: expectedId, connection: "saved" });
  expect((await resolveForPublish(f.deps, { workspaceId: "site", id: expectedId }))?.connection.token).toBe("submitted-token-9876");
  expect((await f.repo.listByWorkspace({ workspaceId: "site" })).map(row => row.id)).toEqual(count === 1 ? ["key-1"] : ["key-1", "key-2", "key-4"]);
  if (count === 2) expect((await resolveForPublish(f.deps, { workspaceId: "site", id: "key-1" }))?.connection.token).toBe("original-token-0");
});

it("a non-string submitted token cannot be persisted by bypassing browser validation", async () => {
  const f = cardFixture({ values: { token: 42 } });
  const request = buildPublishHostCredentialHandler({ deps: f.toolDeps, surfaces: {} as never })(f.ctx);
  await expect(request).rejects.toThrow(PublishCredentialValidationError);
  await expect(request).rejects.toThrow("Enter a token. Spaces alone are not a token.");
  expect(await f.repo.listByWorkspace({ workspaceId: "site" })).toEqual([]);
  expect(f.site.sealer.seal).not.toHaveBeenCalled();
});
