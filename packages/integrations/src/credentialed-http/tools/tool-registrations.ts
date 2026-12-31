/**
 * @file Credential tool orchestration with host-supplied policy, adapters and cards.
 *
 * Requests can mutate an external provider, so the host's write permission gates them; DELETE
 * additionally holds one call for human approval rather than requiring a second model call.
 * Target resolution checks labels and saved hosts before the dialog without decrypting, and
 * an approved DELETE decrypts and sends only after its human answer.
 *
 * Username updates accept only label and username, so an unconfirmed edit cannot carry a token;
 * resolving the label to its row id never decrypts.
 *
 * Secret keystrokes travel browser -> answer route -> exchange -> parked handler -> sealed store,
 * never through model input, results or audit values; absent surface delivery fails closed.
 * The outcome replaces the same form URI after persistence, because delivery alone does not prove
 * sealing succeeded.
 *
 * Rotation resolves its label before opening a card; creation has no existing row to resolve,
 * so the store validates submitted fields and refuses duplicate labels rather than overwriting.
 * File shape, path, size and provider target checks precede decryption; the same provider commits
 * the exact read-only plan it prepared, with abort checked before the commit.
 */
// Mechanical extraction provenance (exact source SHA/path) is in this package's source-map.md.
// Host wiring stays with the consumer; ordering and privacy rationale follow the moved handlers.
// ToolInputError marks caller-correctable validation instead of an internal failure that transports redact.
import type { CredentialWriteFilesRequest, CredentialToolOperations, CredentialToolActorDeps, CredentialToolSetupFailure } from "./credential-tool-operations.js";
import { decorateWithSchema, ToolInputError, requireInputRecord, requireString, adaptLegacyAuthorize, requireToolPermission, buildDomainRegistrations, requireNoInput, withSchemaOnRejection } from "@jini-ai/core";
import type { CredentialedRequestPort, CredentialedRequestRequired, CredentialedRequestOptional, CredentialedRequestResult, CredentialSetConnectionInput as CustomProviderConnectionInput, SourceControlFileWritePlan, SourceControlFileWriter, SourceControlWritePort, CredentialSetSummary as CustomCredentialSummary } from "@jini-ai/core/contracts/credentials";
import type { CustomCredentialToolHost, CustomCredentialToolPorts } from "./credential-tool-host.js";
import { CustomCredentialValidationError, CustomCredentialNotFoundError } from "../sets/store.js";
import { buildAuthorizationHeader } from "../credentialed-request.js";
import { withModelFacingErrors } from "@jini-ai/core/model-facing-tool-errors";
import type { ToolHandler, ToolRegistration } from "@jini-ai/core";
import type { CredentialedRequestOutcome } from "../credentialed-request.js";
import { CredentialedRequestValidationError } from "../../contracts/credentialed-request-errors.js";

import { rejectUnexpectedFields } from './credential-save-handlers.js';
export { createCredentialSaveHandlers } from './credential-save-handlers.js';

type ValidatedWriteFilesInput = CredentialWriteFilesRequest & { readonly owner: string; readonly repo: string };

/**
 * `makeCredentialedRequest` as the model may see it fail: validation and egress rejections schema-decorated
 * using only their classified `callerSafeMessage`. The original rejection is classified once,
 * before any decoration can read its private `.message`.
 *
 * The refusal and requested hostname reach the model; the resolved address stays server-side.
 * A model that can name any host and read back its resolved address can map internal
 * DNS one call at a time (`internal-db.corp` -> `10.0.4.7`). The full message, address included, is
 * kept server-side in the audit entry `makeCredentialedRequest` records (`egressRefusal`).
 *
 * @complexity O(1) beyond `makeCredentialedRequest` itself.
 */
async function makeModelFacingCredentialedRequest({ port, input, catalog, toolId }: { port: CredentialedRequestPort; input: CredentialedRequestRequired & CredentialedRequestOptional; catalog: CustomCredentialToolHost["vocabulary"]["catalog"]; toolId: string }): Promise<CredentialedRequestResult> {
  const { headers, body, ...required } = input;
  try {
    return await port.request(required, { headers, body });
  } catch (error) {
    const classified = port.classifyError({ error });
    if (classified.category === "validation" || classified.category === "egress-refused") {
      throw decorateWithSchema({ toolId, catalog, message: classified.callerSafeMessage });
    }
    throw error;
  }
}

/** `custom_credential_write_files`'s ENTIRE agent-facing result shape — boolean-plus-reason on every
 *  non-success branch, the same discriminated shape {@link SetTokenResult}/{@link CreateCredentialResult}
 *  use below for the identical reason: nothing here could ever be widened to carry the token, and a
 *  caller can always branch on `executed` alone regardless of which branch produced the result.
 *  `reason: "error"` is this tool's own addition — unlike a form submission, the write itself can fail
 *  at the provider API level (a diverged branch, a provider error), which needs a
 *  human-readable `message` the other reasons never carry. That `message` is always caller-safe: a
 *  network failure's detail goes to the server log only, via {@link reportRepositoryWriteFailure}.
 */
type WriteFilesResult =
  | { executed: true; commitSha: string; commitUrl: string; filesWritten: number }
  | { executed: false; cancelled: false; reason: "abandoned" }
  | { executed: false; cancelled: false; reason: "error"; message: string };

/**
 * Commits using the SAME validated provider plan the handler obtained, rather than re-planning.
 * This keeps the tree and branch-freshness checks tied to the read-only reconnaissance result.
 * Keeping the write separate also bounds the handler's branching complexity.
 *
 * @complexity O(1) beyond the provider's `commitFiles`'s own O(files) cost.
 */
async function performRepositoryFilesWrite({ operations, port, provider, resolved, validated, plan }: {
  operations: CredentialToolOperations;
  port: SourceControlWritePort;
  provider: SourceControlFileWriter;
  resolved: { baseUrl: string; connection: CustomProviderConnectionInput };
  validated: ValidatedWriteFilesInput;
  plan: SourceControlFileWritePlan;
}, _optional = {}): Promise<WriteFilesResult> {
  const commitResult = await port.commitFiles({ provider,
    input: { ...writeTarget(resolved, validated), branch: validated.branch, commitMessage: validated.commitMessage, files: validated.files },
    plan });
  if (!commitResult.ok) {
    operations.diagnostics.writeFailure({ phase: "commit", failure: commitResult });
    return { executed: false, cancelled: false, reason: "error", message: commitResult.message };
  }
  return { executed: true, commitSha: commitResult.commitSha, commitUrl: commitResult.commitUrl, filesWritten: validated.files.length };
}

/** Where a write goes: the credential's API plus the `Authorization` header built from its connection. */
function writeTarget(resolved: { baseUrl: string; connection: CustomProviderConnectionInput }, validated: ValidatedWriteFilesInput) {
  return { baseUrl: resolved.baseUrl, authorization: buildAuthorizationHeader({ connection: resolved.connection, schemes: [] }), owner: validated.owner, repo: validated.repo };
}

/** The exact keys `custom_credential_set_username` accepts — nothing else, ever. This is the
 *  structural half of "this tool can never accept a token" promised by the host's tool catalog
 *  description: `additionalProperties: false` on that catalog entry's `inputSchema` is descriptive
 *  only (the kernel "neither parses nor validates" a tool's schema — see `@jini-ai/core`'s own
 *  `ToolDescriptor.inputSchema` doc), so THIS handler-level check is the one that is actually
 *  enforced. */
const SET_USERNAME_ALLOWED_FIELDS: ReadonlySet<string> = new Set(["label", "username"]);

/**
 * Reads and validates this tool's required `username` field: a non-empty string to set it, or `null`
 * to explicitly clear it. Unlike `../sets/store.ts`'s own `validateUsernamePatch` (which validates
 * `updateCustomCredential`'s OPTIONAL `username` patch, where omitting the field entirely means "leave
 * unchanged"), omitting the key here is itself a caller error — this tool exists for exactly one job,
 * set-or-clear, so "say nothing" is never a valid call into it. Mirrors that function's own two
 * non-omitted values and their exact wording for the one case they share (a blank string), so the two
 * surfaces never describe the same rule two different ways.
 *
 * @throws {CustomCredentialValidationError} `username` is omitted, or present but neither `null` nor a
 *   non-empty string.
 * @complexity O(1).
 */
function requireUsernameOrClearSentinel({ input, messages }: { input: Record<string, unknown>; messages: CredentialToolOperations['messages'] }, _optional = {}): string | null {
  if (input.username === undefined) {
    throw new CustomCredentialValidationError(messages.missingUsername);
  }
  if (input.username === null) return null;
  if (typeof input.username !== "string" || input.username.trim() === "") {
    throw new CustomCredentialValidationError(messages.invalidUsername);
  }
  return input.username;
}
type CredentialToolArgs = { routeDeps: CredentialToolActorDeps; host: CustomCredentialToolHost; ports: CustomCredentialToolPorts; operations: CredentialToolOperations };
type TokenArgs = {
  saveToken: ToolHandler;
  routeDeps: Pick<CredentialToolActorDeps, 'authorize' | 'workspaceId'>;
  host: Pick<CustomCredentialToolHost, 'vocabulary'>;
  ports: Pick<CustomCredentialToolPorts, 'credentialedRequest'>;
  operations: Pick<CredentialToolOperations, 'approval' | 'recovery' | 'derivedRisk' | 'modelFacingErrors'> & {
    sets: Pick<CredentialToolOperations['sets'], 'list'>;
    pluginCards: Pick<CredentialToolOperations['pluginCards'], 'load'>;
    messages: Pick<CredentialToolOperations['messages'], 'noDeleteChannel'>;
    ids: Pick<CredentialToolOperations['ids'], 'list' | 'verify' | 'makeRequest' | 'save'>;
  };
};
type ToolHandlerCtx = Parameters<ToolHandler>[0];
type ToolHandlerOptions = NonNullable<Parameters<ToolHandler>[1]>;

// Non-decrypting read-back through the existing store, scoped by the read permission and
// empty-input contract. Saved origins and usernames reach the model; token hints remain
// on human surfaces. One workspace read plus O(n + c) projection for saved rows and active cards.
async function listCredentials(tc: CredentialToolArgs | TokenArgs, ctx: ToolHandlerCtx): Promise<{ credentials: (Omit<CustomCredentialSummary, "tokenHint"> & { pluginId?: string | undefined; usedFor?: readonly string[] })[] }> {
  const { routeDeps, host, operations } = tc;
  requireNoInput({ input: ctx.input });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: host.vocabulary.permissions.read }, { entityType: host.vocabulary.entityType });
  const credentials = await operations.sets.list({});
  const cards = await operations.pluginCards.load({ workspaceId: routeDeps.workspaceId });
  const apiCards = new Map(cards.filter(card => card.saveKind === undefined || card.saveKind === 'api').map(card => [card.ownedApiLabel ?? card.label, card]));
  // Exact owned labels attach display copy only; usedFor never participates in key selection.
  return { credentials: credentials.map(({ tokenHint: _humanHint, ...credential }) => {
    const card = apiCards.get(credential.label);
    return card ? { ...credential, pluginId: card.pluginId, usedFor: card.usedFor ?? [] } : credential;
  }) };
}

async function verifyCredential(tc: CredentialToolArgs | TokenArgs, ctx: ToolHandlerCtx) {
  const { routeDeps, host, operations } = tc;
  const { credentialedRequest } = tc.ports;
  const input = requireInputRecord({ input: ctx.input });
  const label = requireString({ input, key: "label" });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: host.vocabulary.permissions.read }, { entityType: host.vocabulary.entityType });
  return operations.recovery.withSetup({ label, verification: true, invoke: () => credentialedRequest.verify({ workspaceId: routeDeps.workspaceId, label }) }, {});
}

// Validate the secret-free username shape before checking write permission.
async function setCredentialUsername(tc: CredentialToolArgs, ctx: ToolHandlerCtx): Promise<CustomCredentialSummary> {
  const { routeDeps, host, operations } = tc;
  const input = requireInputRecord({ input: ctx.input });
  rejectUnexpectedFields({ input, allowedFields: SET_USERNAME_ALLOWED_FIELDS, message: required => operations.messages.unexpectedUsername(required) });
  const label = requireString({ input, key: "label" });
  const username = requireUsernameOrClearSentinel({ input, messages: operations.messages });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: host.vocabulary.permissions.write }, { entityType: host.vocabulary.entityType });

  // Non-decrypting label->id resolution — same lookup `resolveRequestTarget` above uses for the
  // identical reason: a bad label should never cost a decrypt, and this update never needs one
  // either (see `CustomCredentialsToolDeps.siteAssistantSecretKeyring`'s own doc).
  const existing = await operations.sets.byLabel({ label });
  if (!existing) {
    throw new CustomCredentialNotFoundError(operations.messages.notFoundLabel({ label }));
  }

  ctx.signal.throwIfAborted();
  return operations.sets.setUsername({ id: existing.id, username });
}

// GET/POST/PUT/PATCH run immediately (no ceremony — parity with the site). DELETE opens an
// in-chat confirmation and parks until answered; see this file's own header for the full
// mechanism and why. All shape/security-boundary validation (`method`/`url`/`headers`/`body`,
// label existence, host allowlist) happens inside `resolveRequestTarget`/`makeCredentialedRequest`
// themselves — this handler's only job is deciding WHETHER to gate, never re-validating.
async function makeCredentialRequest(tc: CredentialToolArgs | TokenArgs, ctx: ToolHandlerCtx, { emitSurface }: ToolHandlerOptions = {}): Promise<CredentialedRequestOutcome | CredentialToolSetupFailure> {
  const { routeDeps, host, operations } = tc;
  const { credentialedRequest } = tc.ports;
  ctx = { ...ctx, input: structuredClone(ctx.input), principal: { ...ctx.principal }, run: { ...ctx.run } };
  const input = requireInputRecord({ input: ctx.input });
  const label = requireString({ input, key: "label" });
  const method = requireString({ input, key: "method" });
  const url = requireString({ input, key: "url" });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: host.vocabulary.permissions.write }, { entityType: host.vocabulary.entityType });

  if (method !== "DELETE") {
    return operations.recovery.withSetup({ label, url, invoke: () => makeModelFacingCredentialedRequest({ port: credentialedRequest, input: { workspaceId: routeDeps.workspaceId, label, method, url, headers: input.headers, body: input.body }, catalog: host.vocabulary.catalog, toolId: operations.ids.makeRequest }) }, {});
  }

  // Non-decrypting: a declined/expired/off-allowlist DELETE must never have cost a decrypt.
  // Classify the original preflight rejection once before map-level message publication.
  // Preserve the validation class and existing DELETE text; only caller-safe copy may enter it.
  // Other rejection identities stay unchanged. Schema decoration here would change that text.
  const target = await operations.recovery.withSetup({ label, url, invoke: async () => {
    try { return await credentialedRequest.resolveTarget({ workspaceId: routeDeps.workspaceId, label, url }); }
    catch (error) {
      const classified = credentialedRequest.classifyError({ error });
      if (classified.category === "validation") throw new CredentialedRequestValidationError({ message: classified.callerSafeMessage });
      throw error;
    }
  } }, {});
  if ("credentialSetup" in target) return target;

  // Fail closed rather than degrade — same posture `content_post_delete`'s own handler documents:
  // an execution context that cannot hold this call open cannot run a gated DELETE at all.
  if (!emitSurface) {
    // A `ToolInputError` with the wording unchanged: a bare `Error` is redacted to a 500 that
    // no allowlist rule can rescue. No code prefix — the per-tool suites pin this exact string.
    throw new ToolInputError({ message: operations.messages.noDeleteChannel });
  }

  // A run aborted during reconnaissance must not proceed to the external commit.
  if (ctx.signal.aborted) return { executed: false, cancelled: false, reason: "abandoned" };
  return operations.approval.handler({
    prepare: async () => ({ label: target.label, host: target.url.host, path: `${target.url.pathname}${target.url.search}` }),
    describe: ({ prepared }) => ({ ask: true, description: operations.approval.describeDelete(prepared) }),
    askHuman: (required, optional) => operations.approval.askHuman(required, optional),
    run: async ({ ctx: approvedCtx }) => {
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: approvedCtx.principal.id, permission: host.vocabulary.permissions.write }, { entityType: host.vocabulary.entityType });
      if (approvedCtx.signal.aborted) return { executed: false, cancelled: false, reason: "abandoned" };
      const frozen = requireInputRecord({ input: approvedCtx.input });
      return operations.recovery.withSetup({ label, url, invoke: () => makeModelFacingCredentialedRequest({ port: credentialedRequest, input: { workspaceId: routeDeps.workspaceId, label, method: "DELETE", url, headers: frozen.headers, body: frozen.body }, catalog: host.vocabulary.catalog, toolId: operations.ids.makeRequest }) }, {});
    },
    notConfirmed: ({ reason }) => reason === "declined" ? { executed: false, cancelled: true } : { executed: false, cancelled: false, reason },
  })(ctx, { emitSurface }) as Promise<CredentialedRequestOutcome | CredentialToolSetupFailure>;
}

// See this file's header for file-write validation, provider-plan and freshness boundaries.
async function writeCredentialFiles(tc: CredentialToolArgs, ctx: ToolHandlerCtx): Promise<WriteFilesResult> {
  const { routeDeps, host, operations } = tc;
  const { sourceControlWrite } = tc.ports;
  const input = requireInputRecord({ input: ctx.input });
  const label = requireString({ input, key: "label" });
  // Decorate validation refusals only; resolve/plan/commit failures keep their own classification.
  const shapeRejection = { toolId: operations.ids.writeFiles, catalog: host.vocabulary.catalog, isShapeRejection: ({ error }: { error: unknown }) => error instanceof CustomCredentialValidationError };
  const request = await withSchemaOnRejection({ ...shapeRejection, fn: async () =>
    operations.policy.validateWriteFiles({ branch: input.branch, commitMessage: input.commitMessage, files: input.files })
  });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: host.vocabulary.permissions.write }, { entityType: host.vocabulary.entityType });

  // The host first, from the credential's plaintext base URL (no decrypt): its owner/repo rules
  // decide whether this call is well formed at all.
  const summary = await operations.sets.byLabel({ label });
  if (!summary) {
    throw new CustomCredentialNotFoundError(operations.messages.notFoundLabel({ label }));
  }
  const built = await sourceControlWrite.build({ workspaceId: routeDeps.workspaceId, baseUrl: summary.baseUrl });
  // Build and plan refusals name what the caller can change; a bare `Error` reaches them as a redacted 500.
  if (!built.ok) throw new ToolInputError({ message: operations.messages.writeFailure({ message: built.message }) });
  const provider = built.provider;
  const target = await withSchemaOnRejection({ ...shapeRejection, fn: async () => sourceControlWrite.validateTarget({ provider, target: { owner: input.owner, repo: input.repo } }) });
  const validated: ValidatedWriteFilesInput = { ...request, ...target };

  // Planning needs the token; a row deleted since the metadata read fails as not found.
  const resolved = await operations.sets.resolve({ label });
  if (!resolved) {
    throw new CustomCredentialNotFoundError(operations.messages.notFoundLabel({ label }));
  }

  const planResult = await sourceControlWrite.planFileWrite({ provider, input: { ...writeTarget(resolved, validated), branch: validated.branch, files: validated.files } });
  if (!planResult.ok) {
    operations.diagnostics.writeFailure({ phase: "plan", failure: planResult });
    throw new ToolInputError({ message: operations.messages.writeFailure({ message: planResult.message }) });
  }

  // A run aborted during reconnaissance must not proceed to the external commit.
  if (ctx.signal.aborted) return { executed: false, cancelled: false, reason: "abandoned" };
  return performRepositoryFilesWrite({ operations, port: sourceControlWrite, provider, resolved, validated, plan: planResult.plan });
}

/**
 * Credential tool handlers over required host operations and core-only consumer contracts.
 *
 * @complexity O(t) wiring, plus the bounded costs of each named host operation.
 */
/** @agent-note operations.ids must exactly match catalog, metadata and risk names and the host answer routing. */
export function createCredentialToolRegistrations(tc: CredentialToolArgs | TokenArgs, _optional = {}): ToolRegistration[] {
  const { host, operations } = tc;
  const handlers: Record<string, ToolHandler> = {
    [operations.ids.list]: ctx => listCredentials(tc, ctx),
    [operations.ids.verify]: ctx => verifyCredential(tc, ctx),
    ...('saveToken' in tc ? {} : { [tc.operations.ids.setUsername]: (ctx: ToolHandlerCtx) => setCredentialUsername(tc, ctx) }),
    [operations.ids.makeRequest]: (ctx, options) => makeCredentialRequest(tc, ctx, options),
  };
  if ('saveToken' in tc) handlers[operations.ids.save] = tc.saveToken;
  else {
    handlers[tc.operations.ids.writeFiles] = ctx => writeCredentialFiles(tc, ctx);
  }
  return buildDomainRegistrations({ metadata: host.vocabulary.metadata,
    domain: host.vocabulary.domain,
    catalogModule: host.vocabulary.catalogModule,
    catalog: host.vocabulary.catalog,
    handlers: withModelFacingErrors({ handlers, rules: operations.modelFacingErrors }),
    derivedRisk: operations.derivedRisk,
  });
}
