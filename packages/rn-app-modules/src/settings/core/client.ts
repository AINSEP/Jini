/**
 * @file The app-facing Settings boundary: policy, scoped authorization, canonical reads and
 * revision-guarded writes over Jini's own settings ledger.
 *
 * This is deliberately thin. Inheritance comes from `getEffective`, writes from `set`/`clear`,
 * persistence from `SettingsRepoPort`, and the concurrency guard from `expectedRevisionSeq` in
 * the canonical second options argument. What is added here is only what an app boundary needs:
 * an allowlisted app, an authoritative kill switch, a host-owned workspace/namespace mapping,
 * actor and target scoping, and a pinned policy/grant generation that in-flight work must still
 * match before it may publish a value or commit a write.
 *
 * A write addresses exactly one layer, so `expectedRevisionSeq` is that layer's stored seq -
 * never an inherited value's, and never a definition version. Writes keep Jini's own outer
 * transaction (`skipTransaction` on the inner call, never `skipAuthorize`) so a binding or
 * generation change observed inside it rolls the value and its revision back together.
 */
import { describeErrorParts } from '@jini-ai/core/model-facing-tool-errors';
import type { JsonValue, UUID } from '@jini-ai/core/primitives';
import {
  clear, getEffective, resolveDefinition, set,
  type ResolvedSetting, type SettingScope, type SettingsRepoPort, type SettingsWriteServiceDeps,
} from '@jini-ai/core/settings';
import { authorizeSettingsAction, type SettingsAuthorizeFn } from './authorization.js';
import type {
  SettingsAppPolicy, SettingsFeedPage, SettingsFeedRequest, SettingsHostBinding, SettingsLayerRequest,
  SettingsLayerSnapshot, SettingsReadPermissions, SettingsReadRequest, SettingsScope, SettingsSetRequest,
  SettingsWriteOptions,
} from './contracts.js';
import {
  SettingsAuthorizationError, SettingsGrantRevokedError, SettingsInputError, SettingsPolicyChangedError, SettingsPolicyUnavailableError,
} from './errors.js';
import { createFencedSettingsRepo } from './fence.js';
import { boundedFeedLimit, decodeFeedCursor, encodeFeedCursor, readSettingsFeed } from './feed.js';
import { readAddressedValue } from './layer.js';
import { checkSettingsPolicy } from './policy.js';
import { normalizeSettingsScope, settingsScopeKey } from './scope.js';
import type { SettingsSession } from './session.js';

/** What a client needs from its host: canonical write deps, policy, read permissions, scope and session. */
export interface CreateSettingsClientRequired {
  readonly deps: SettingsWriteServiceDeps;
  readonly policy: SettingsAppPolicy;
  readonly permissions: SettingsReadPermissions;
  readonly scope: SettingsScope;
  readonly session: SettingsSession;
}

/** The app-facing surface. Every method is confined to the client's fixed scope. */
export interface SettingsClient {
  readonly scope: Readonly<SettingsScope>;
  /** Canonical user > workspace > global > default resolution for one key. */
  readEffective(request: SettingsReadRequest): Promise<ResolvedSetting | null>;
  /** The addressed layer's stored row, for the revision a write must expect. */
  readLayer(request: SettingsLayerRequest): Promise<SettingsLayerSnapshot>;
  /** Canonical set with a required target-layer revision guard. */
  set(request: SettingsSetRequest, options: SettingsWriteOptions): Promise<{ value: JsonValue; revisionSeq: number }>;
  /** Canonical clear with a required target-layer revision guard. */
  clear(request: SettingsLayerRequest, options: SettingsWriteOptions): Promise<{ revisionSeq: number }>;
  /** Visible change namespaces after the session's or the caller's cursor. */
  feed(request?: SettingsFeedRequest): Promise<SettingsFeedPage>;
  /** A client at the current grant epoch after the host re-authorizes; the feed cursor is kept. */
  reconnect(): Promise<SettingsClient>;
}

/** The normalized, shared state one client operates on. */
interface SettingsClientContext {
  readonly deps: SettingsWriteServiceDeps;
  readonly policy: SettingsAppPolicy;
  readonly permissions: SettingsReadPermissions;
  readonly scope: SettingsScope;
  readonly session: SettingsSession;
  readonly partitionKey: string;
  readonly epoch: number;
  readonly policyGeneration: number;
}

const SCOPES: readonly SettingScope[] = ['user', 'workspace', 'global'];

/** A non-empty trimmed string. The trimmed value is used everywhere after validation. */
function requiredText(required: { value: unknown; field: string }): string {
  if (typeof required.value !== 'string') throw new SettingsInputError({ message: `${required.field} must be a non-empty string` });
  const trimmed = required.value.trim();
  if (trimmed.length === 0) throw new SettingsInputError({ message: `${required.field} must be a non-empty string` });
  return trimmed;
}

/** A JavaScript caller can pass any string; only the canonical three layers are addressable. */
function requiredLayer(required: { scope: unknown }): SettingScope {
  const { scope } = required;
  if (scope !== 'user' && scope !== 'workspace' && scope !== 'global') {
    throw new SettingsInputError({ message: `scope must be one of ${SCOPES.join(', ')}` });
  }
  return scope;
}

/** App-facing writes require the revision option the canonical function treats as optional. */
function requiredRevision(required: { value: unknown }): number {
  if (typeof required.value !== 'number' || !Number.isSafeInteger(required.value) || required.value < 0) {
    throw new SettingsInputError({ message: 'expectedRevisionSeq must be a non-negative integer' });
  }
  return required.value;
}

/** Deep copy of a JSON value. `JsonValue` is JSON by contract, so the round trip is total. */
function copyJson(value: JsonValue): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

/** The member a call addresses: the explicit target, or the actor itself. */
function targetMember(required: { scope: SettingsScope; memberId: UUID | undefined }): UUID {
  return required.memberId === undefined
    ? required.scope.actorId
    : requiredText({ value: required.memberId, field: 'memberId' });
}

/** The layer a write addresses: global has no workspace, workspace has no member. */
function addressedLayer(required: { scope: SettingScope; workspaceId: UUID; memberId: UUID }): { workspaceId: UUID | null; memberId: UUID | null } {
  if (required.scope === 'global') return { workspaceId: null, memberId: null };
  if (required.scope === 'workspace') return { workspaceId: required.workspaceId, memberId: null };
  return { workspaceId: required.workspaceId, memberId: required.memberId };
}

/**
 * Read one generation before admitting work or releasing a result. The earlier fence described
 * this as "Reads the host's current policy generation for this client's partition; a throw is superseded."
 * A failed read still blocks access and now raises a distinct policy-unavailable error.
 */
function currentPolicyGeneration({ policy, scope }: Pick<SettingsClientContext, 'policy' | 'scope'>): number {
  try {
    return policy.generation({ appId: scope.appId, environment: scope.environment });
  } catch (cause) {
    // The client can inspect the cause, so keep only the approved class and code.
    throw new SettingsPolicyUnavailableError({ cause: describeErrorParts({ err: cause }) });
  }
}

/**
 * The entry gate: authoritative policy, pinned policy generation, then grant epoch.
 *
 * The switch is checked first so a closed switch reports itself even when the grant is also gone;
 * each condition is independently sufficient to refuse.
 */
function requireUsableHost(required: { context: SettingsClientContext }): SettingsHostBinding {
  const { context } = required;
  const binding = checkSettingsPolicy({ policy: context.policy, scope: context.scope });
  if (currentPolicyGeneration(context) !== context.policyGeneration) {
    throw new SettingsPolicyChangedError();
  }
  if (context.session.isRevoked({ partitionKey: context.partitionKey })
    || context.session.epoch({ partitionKey: context.partitionKey }) !== context.epoch) {
    throw new SettingsGrantRevokedError();
  }
  return binding;
}

/** Re-checks the pinned generation, grant and binding after an await, before data is released. */
function assertCurrentAccess(required: { context: SettingsClientContext; binding: SettingsHostBinding }): void {
  const { context, binding } = required;
  const current = requireUsableHost({ context });
  if (current.workspaceId !== binding.workspaceId || current.namespace !== binding.namespace) {
    throw new SettingsPolicyChangedError();
  }
}

/**
 * A per-operation view of the canonical repo. Its identity is new every call, so Jini's
 * repository-keyed definition cache cannot answer a lookup made after host invalidation.
 */
function fenceFor(required: { context: SettingsClientContext; binding: SettingsHostBinding }): SettingsRepoPort {
  return createFencedSettingsRepo({
    repo: required.context.deps.repo,
    namespace: required.binding.namespace,
    assertCurrent: () => assertCurrentAccess(required),
  });
}

/**
 * Canonical write deps over the fence, with the app partition attached to every host decision.
 * Jini's `AuthorizeFn` ignores the two extra fields; a partition-aware host can read them.
 */
function writeDeps(required: { context: SettingsClientContext; repo: SettingsRepoPort }): SettingsWriteServiceDeps {
  const { context, repo } = required;
  const authorize = context.deps.authorize as SettingsAuthorizeFn;
  return {
    ...context.deps,
    repo,
    authorize: params => authorize({
      ...params,
      appId: context.scope.appId,
      environment: context.scope.environment,
    }),
  };
}

/** A member target must be an active member of this workspace before it is authorized. */
async function assertActiveMember(required: { context: SettingsClientContext; memberId: UUID; permission: string }): Promise<void> {
  const { context, memberId, permission } = required;
  if (memberId === context.scope.actorId) return;
  const principal = await context.deps.principals.findActiveById({ workspaceId: context.scope.workspaceId, id: memberId });
  if (!principal) {
    throw new SettingsAuthorizationError({ permission, reason: `target '${memberId}' is not an active member of this workspace` });
  }
}

/** Authorizes one read of a member layer; another member needs the cross-member permission. */
async function authorizeRead(required: { context: SettingsClientContext; memberId: UUID }): Promise<void> {
  const { context, memberId } = required;
  const isSelf = memberId === context.scope.actorId;
  const permission = isSelf ? context.permissions.read : context.permissions.readOtherMember;
  await assertActiveMember({ context, memberId, permission });
  await authorizeSettingsAction({
    epoch: context.epoch,
    target: memberId,
    permission,
    principalId: context.scope.actorId,
    workspaceId: context.scope.workspaceId,
    appId: context.scope.appId,
    environment: context.scope.environment,
    authorize: context.deps.authorize as SettingsAuthorizeFn,
  });
}

/** Canonical four-level resolution; `defVersion` is metadata about the definition. */
async function readEffective(required: { context: SettingsClientContext; request: SettingsReadRequest }): Promise<ResolvedSetting | null> {
  const { context, request } = required;
  const key = requiredText({ value: request.key, field: 'key' });
  const memberId = targetMember({ scope: context.scope, memberId: request.memberId });
  const binding = requireUsableHost({ context });
  await authorizeRead({ context, memberId });
  assertCurrentAccess({ context, binding });
  const resolved = await getEffective({
    deps: { repo: fenceFor({ context, binding }) },
    namespace: binding.namespace,
    key,
    scopeContext: { workspaceId: context.scope.workspaceId, principalId: memberId },
  });
  assertCurrentAccess({ context, binding });
  return resolved === null ? null : { ...resolved, value: copyJson(resolved.value) };
}

/** The addressed layer's stored row; the definition's own version is deliberately not reported. */
async function readLayer(required: { context: SettingsClientContext; request: SettingsLayerRequest }): Promise<SettingsLayerSnapshot> {
  const { context, request } = required;
  const key = requiredText({ value: request.key, field: 'key' });
  const layer = requiredLayer({ scope: request.scope });
  const memberId = targetMember({ scope: context.scope, memberId: request.memberId });
  const binding = requireUsableHost({ context });
  await authorizeRead({ context, memberId });
  assertCurrentAccess({ context, binding });
  const repo = fenceFor({ context, binding });
  const definition = await resolveDefinition({ repo }, {
    namespace: binding.namespace,
    key,
    workspaceId: layer === 'global' ? null : context.scope.workspaceId,
  });
  assertCurrentAccess({ context, binding });
  const record = definition === null ? null : await readAddressedValue({
    repo, settingId: definition.settingId, scope: layer,
    workspaceId: context.scope.workspaceId, memberId,
  });
  assertCurrentAccess({ context, binding });
  const addressed = addressedLayer({ scope: layer, workspaceId: context.scope.workspaceId, memberId });
  return {
    scope: layer,
    workspaceId: addressed.workspaceId,
    memberId: addressed.memberId,
    state: record?.state ?? null,
    value: record === null ? null : copyJson(record.valueJson),
    revisionSeq: record?.seq ?? 0,
  };
}

/** Canonical set, pinned to the client's workspace and guarded by the addressed layer's seq. */
async function writeSet(required: {
  context: SettingsClientContext; request: SettingsSetRequest; options: SettingsWriteOptions;
}): Promise<{ value: JsonValue; revisionSeq: number }> {
  const { context, request, options } = required;
  const key = requiredText({ value: request.key, field: 'key' });
  const layer = requiredLayer({ scope: request.scope });
  const expectedRevisionSeq = requiredRevision({ value: options?.expectedRevisionSeq });
  if (request.value === undefined) throw new SettingsInputError({ message: 'value must be a JSON value' });
  const memberId = targetMember({ scope: context.scope, memberId: request.memberId });
  const binding = requireUsableHost({ context });
  const value = copyJson(request.value);
  const deps = writeDeps({ context, repo: fenceFor({ context, binding }) });
  const written = await context.deps.repo.transaction(async () => {
    assertCurrentAccess({ context, binding });
    const result = await set({
      deps,
      input: {
        namespace: binding.namespace,
        key,
        scope: layer,
        value,
        workspaceId: layer === 'global' ? undefined : context.scope.workspaceId,
        principalId: layer === 'user' ? memberId : undefined,
        callerPrincipalId: context.scope.actorId,
        authWorkspaceId: context.scope.workspaceId,
        skipTransaction: true,
      },
    }, { expectedRevisionSeq });
    // The final synchronous check is inside the transaction: a grant or binding that changed
    // while the canonical write awaited rolls the value and its revision back together.
    assertCurrentAccess({ context, binding });
    return result;
  });
  return { value: copyJson(written.value), revisionSeq: written.revisionSeq };
}

/** Canonical clear with the same addressed-layer guard as {@link writeSet}. */
async function writeClear(required: {
  context: SettingsClientContext; request: SettingsLayerRequest; options: SettingsWriteOptions;
}): Promise<{ revisionSeq: number }> {
  const { context, request, options } = required;
  const key = requiredText({ value: request.key, field: 'key' });
  const layer = requiredLayer({ scope: request.scope });
  const expectedRevisionSeq = requiredRevision({ value: options?.expectedRevisionSeq });
  const memberId = targetMember({ scope: context.scope, memberId: request.memberId });
  const binding = requireUsableHost({ context });
  const deps = writeDeps({ context, repo: fenceFor({ context, binding }) });
  return context.deps.repo.transaction(async () => {
    assertCurrentAccess({ context, binding });
    const result = await clear({
      deps,
      input: {
        namespace: binding.namespace,
        key,
        scope: layer,
        workspaceId: layer === 'global' ? undefined : context.scope.workspaceId,
        principalId: layer === 'user' ? memberId : undefined,
        callerPrincipalId: context.scope.actorId,
        authWorkspaceId: context.scope.workspaceId,
        skipTransaction: true,
      },
    }, { expectedRevisionSeq });
    assertCurrentAccess({ context, binding });
    return result;
  });
}

/** One feed page after the session cursor (or the caller's), stored for a reconnect. */
async function readFeed(required: { context: SettingsClientContext; request: SettingsFeedRequest | undefined }): Promise<SettingsFeedPage> {
  const { context, request } = required;
  const binding = requireUsableHost({ context });
  await authorizeRead({ context, memberId: context.scope.actorId });
  assertCurrentAccess({ context, binding });
  const limit = boundedFeedLimit({ limit: request?.limit });
  const sinceSeq = request?.cursor === undefined
    ? (context.session.cursor({ partitionKey: context.partitionKey }) ?? 0)
    : decodeFeedCursor({ cursor: request.cursor, partitionKey: context.partitionKey });
  const page = await readSettingsFeed({
    repo: context.deps.repo,
    workspaceId: context.scope.workspaceId,
    viewerPrincipalId: context.scope.actorId,
    namespace: binding.namespace,
    sinceSeq,
    limit,
  });
  assertCurrentAccess({ context, binding });
  const checkpoint = context.session.cursor({ partitionKey: context.partitionKey }) ?? 0;
  if (page.nextSeq >= checkpoint) {
    context.session.saveCursor({ partitionKey: context.partitionKey, seq: page.nextSeq });
  }
  return {
    namespaces: Object.freeze(page.namespaces),
    cursor: encodeFeedCursor({ partitionKey: context.partitionKey, seq: page.nextSeq }),
    nextSeq: page.nextSeq,
    hasMore: page.hasMore,
  };
}

/**
 * Re-authorizes at the current epoch and returns a fresh client; the shared cursor survives.
 *
 * Unlike an operation on an old client, reconnect deliberately captures the *current* epoch and
 * generation - that is how access is restored after a re-grant - then refuses if either changed
 * while the host decision was awaited.
 */
async function reconnectClient(required: { context: SettingsClientContext }): Promise<SettingsClient> {
  const { context } = required;
  const binding = checkSettingsPolicy({ policy: context.policy, scope: context.scope });
  if (context.session.isRevoked({ partitionKey: context.partitionKey })) throw new SettingsGrantRevokedError();
  const epoch = context.session.epoch({ partitionKey: context.partitionKey });
  const generation = currentPolicyGeneration(context);
  await authorizeSettingsAction({
    epoch,
    target: context.scope.actorId,
    permission: context.permissions.read,
    principalId: context.scope.actorId,
    workspaceId: context.scope.workspaceId,
    appId: context.scope.appId,
    environment: context.scope.environment,
    authorize: context.deps.authorize as SettingsAuthorizeFn,
  });
  if (context.session.isRevoked({ partitionKey: context.partitionKey })
    || context.session.epoch({ partitionKey: context.partitionKey }) !== epoch) {
    throw new SettingsGrantRevokedError();
  }
  if (currentPolicyGeneration(context) !== generation) throw new SettingsPolicyChangedError();
  const current = checkSettingsPolicy({ policy: context.policy, scope: context.scope });
  if (current.workspaceId !== binding.workspaceId || current.namespace !== binding.namespace) {
    throw new SettingsPolicyChangedError();
  }
  return createSettingsClient({
    deps: context.deps, policy: context.policy, permissions: context.permissions,
    scope: context.scope, session: context.session,
  });
}

/**
 * Creates the app-facing boundary. The scope is normalized and frozen; the policy generation and
 * grant epoch are captured once, and every call must still match them before it may release data
 * or commit a write.
 *
 * @example
 * const client = createSettingsClient({ deps, policy, permissions, scope, session });
 * const row = await client.readLayer({ key: 'greeting', scope: 'workspace' });
 * await client.set({ key: 'greeting', scope: 'workspace', value: 'hello' }, { expectedRevisionSeq: row.revisionSeq });
 * @complexity O(1) construction; each call delegates once to the canonical ledger.
 */
export function createSettingsClient(required: CreateSettingsClientRequired): SettingsClient {
  const scope = normalizeSettingsScope({ scope: required.scope });
  const partitionKey = settingsScopeKey({ scope });
  const context: SettingsClientContext = {
    deps: required.deps,
    policy: required.policy,
    permissions: required.permissions,
    scope,
    session: required.session,
    partitionKey,
    epoch: required.session.epoch({ partitionKey }),
    policyGeneration: currentPolicyGeneration({ policy: required.policy, scope }),
  };
  return {
    scope,
    readEffective: request => readEffective({ context, request }),
    readLayer: request => readLayer({ context, request }),
    set: (request, options) => writeSet({ context, request, options }),
    clear: (request, options) => writeClear({ context, request, options }),
    feed: request => readFeed({ context, request }),
    reconnect: () => reconnectClient({ context }),
  };
}
