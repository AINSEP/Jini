import { listSettingsDefinitions, readEffectiveSettings, readRawSetting } from "./read-service.js";
import { registerDefinitions, type SettingsWriteServiceDeps } from "./write-service.js";
import { clear } from "./write-values.js";
import { resetNamespace, type ResetNamespaceRequired } from "./write-reset.js";
import type { SettingsService, SettingsPermissions } from "./route-policy.js";

import { resolveDefinitionRaw, type DefinitionInput } from "./settings.js";
import { NON_REGISTER_DEFINITION_OPS, parseNonRegisterDefinitionOp, type DefinitionOpRequestItem } from "./definitions-dispatch.js";
import { collectChangedNamespaces, type ChangeFeedViewer, type ChangeFeedBatch } from "./change-feed.js";
import type { SettingsRepoPort } from "./ports.js";
import { SCOPE_BIT, type SettingOwnerKind, type SettingValueSchema } from "./types.js";
import type { JsonValue } from "../primitives/index.js";

export type DefinitionResult = { applied: Array<{ key: string; op: string; status: string }> } | { unknownOp: string };
export interface SettingsChangeFeed {
  head(required: Record<string, never>): Promise<number>;
  /** Cursor advances across invisible rows. The emitted id must use batch.cursor. */
  collect(required: { sinceSeq: number; limit: number; viewer: ChangeFeedViewer }): Promise<ChangeFeedBatch & { examinedCount: number }>;
}

/** Translate the CMS permission vocabulary to host policy before any write reaches the chokepoint. */
function withHostPermissions(
  { original, permissions }: { original: SettingsWriteServiceDeps; permissions: SettingsPermissions },
): SettingsWriteServiceDeps {
  const permissionMap = new Map([
    ["settings.definitions.manage", permissions.manageDefinitions],
    ["settings.global.write", permissions.writeGlobal],
    ["settings.workspace.write", permissions.writeWorkspace],
    ["settings.user.self.write", permissions.writeUserSelf],
    ["settings.user.write", permissions.writeUserOther],
    ["settings.reset.global", permissions.reset.global],
    ["settings.reset.workspace", permissions.reset.workspace],
    ["settings.reset.user", permissions.reset.user],
  ]);
  const deps: SettingsWriteServiceDeps = { ...original,
    authorize: (input) => {
      const permission = permissionMap.get(input.permission);
      if (permission === undefined) return Promise.resolve({ allowed: false, reason: "unknown_settings_permission" });
      return original.authorize({ ...input, permission });
    },
  };
  return deps;
}

/** Keep the CMS write chokepoint while translating its permission vocabulary to host policy.
 * Bind ledger reads, clear and reset; hosts must supply their validated setter to SettingsService.
 * Effective reads scan definitions and resolve each namespace key; mutations inherit CMS transactions/errors.
 * @complexity O(1) setup. Per operation: O(definitions + keys) reads, or O(batch size) writes.
 * @example createCmsSettingsService({ deps: cmsPorts, permissions });
 */
export function createCmsSettingsService(required: {
  deps: SettingsWriteServiceDeps; permissions: SettingsPermissions;
}): Omit<SettingsService, "set"> & {
  definitions(input: { items: readonly unknown[]; callerPrincipalId: string; authWorkspaceId: string }): Promise<DefinitionResult>;
} {
  const { deps: original, permissions } = required;
  const deps = withHostPermissions({ original, permissions });
  const repo = deps.repo;
  return {
    listDefinitions: (input) => listSettingsDefinitions({ repo, ...input }),
    effective: (input) => readEffectiveSettings({ repo, ...input }),
    raw: (input) => readRawSetting({ repo, ...input }),
    clear: (input) => clear({ deps, input }),
    reset: (request) => {
      const input = { ...request, workspaceId: request.workspaceId ?? request.authWorkspaceId };
      // Global values live in the platform partition. Site definitions cannot allow that scope.
      const definitionWorkspaceId = input.scope === "global" ? null : (input.workspaceId ?? null);
      return resetNamespace({ deps, input, keysInNamespace: [] }, {
        selectSavedKeys: () => savedResetKeys(repo, input, definitionWorkspaceId),
      });
    },
    definitions: ({ items, callerPrincipalId, authWorkspaceId }) => applyDefinitions({ deps, items, callerPrincipalId, authWorkspaceId }),
  };
}

async function savedResetKeys(
  repo: SettingsRepoPort, input: ResetNamespaceRequired["input"], workspaceId: string | null,
): Promise<ReadonlyMap<string, number>> {
  const definitions = workspaceId === null
    ? await repo.listActiveDefinitions({ workspaceId })
    : await listSettingsDefinitions({ repo, workspaceId });
  const keys = new Set(definitions.filter((row) => row.namespace === input.namespace).map((row) => row.key));
  const seen = new Set<string>();
  const selected = new Map<string, number>();
  for (const key of keys) {
    // Resolve as the write will, so a site definition takes precedence and aliases share the same value.
    const definition = await resolveDefinitionRaw({ repo }, { namespace: input.namespace, key, workspaceId });
    if (!definition || definition.status === "tombstone" || !(definition.scopes & SCOPE_BIT[input.scope])) continue;
    if (seen.has(definition.settingId)) continue;
    seen.add(definition.settingId);
    const value = await readResetValue(repo, input, definition.settingId);
    if (value?.state === "set") selected.set(key, value.seq);
  }
  return selected;
}

function readResetValue(repo: SettingsRepoPort, input: ResetNamespaceRequired["input"], settingId: string) {
  if (input.scope === "global") return repo.getGlobalValue(settingId);
  if (input.workspaceId === undefined) return null;
  const address = { workspaceId: input.workspaceId, settingId };
  if (input.scope === "workspace") return repo.getWorkspaceValue(address);
  return repo.getUserValue({ ...address, principalId: input.principalId ?? input.callerPrincipalId });
}

/** Preserve register batching and ordered non-register writes over existing CMS operation contracts.
 * Unknown operations return their name. Earlier non-register writes are not rolled back by later failures.
 * @complexity O(item count) time/space plus CMS effects; this batch is not atomic.
 */
export async function applyDefinitions(required: {
  deps: SettingsWriteServiceDeps; items: readonly unknown[]; callerPrincipalId: string; authWorkspaceId: string;
}): Promise<DefinitionResult> {
  const { deps, items, callerPrincipalId, authWorkspaceId } = required;
  const toRegister: DefinitionInput[] = [];
  const applied: Array<{ key: string; op: string; status: string }> = [];
  for (const raw of items) {
    const item = parseDefinitionItem(raw as Record<string, unknown>, { authWorkspaceId });
    if (item.op === "register") {
      toRegister.push(toRegisterInput(item));
    } else {
      const parsedOp = parseNonRegisterDefinitionOp({ op: item.op });
      if (!parsedOp) return { unknownOp: item.op };
      await NON_REGISTER_DEFINITION_OPS[parsedOp]({ ctx: { deps, callerPrincipalId, authWorkspaceId }, item: toOpItem(item) });
    }
    applied.push({ key: `${item.namespace}.${item.key}`, op: item.op, status: "applied" });
  }
  if (toRegister.length) await registerDefinitions({ deps, input: { definitions: toRegister, callerPrincipalId, authWorkspaceId } });
  return { applied };
}

/** One request item with the fields every op shares normalized; `raw` keeps the op-specific rest. */
interface ParsedDefinitionItem {
  op: string; namespace: string; key: string; ownerKind: SettingOwnerKind; workspaceId: string | null;
  defaultValue: JsonValue | null; raw: Record<string, unknown>;
}

/** Site definitions live in the caller's workspace; every other owner is platform-wide. Pure, O(1). */
function parseDefinitionItem(raw: Record<string, unknown>, context: { authWorkspaceId: string }): ParsedDefinitionItem {
  const ownerKind = raw.ownerKind as SettingOwnerKind;
  return {
    op: String(raw.op ?? "register"),
    namespace: String(raw.namespace ?? ""),
    key: String(raw.key ?? ""),
    ownerKind,
    workspaceId: ownerKind === "site" ? context.authWorkspaceId : null,
    defaultValue: (raw.defaultJson ?? null) as JsonValue | null,
    raw,
  };
}

function toRegisterInput(item: ParsedDefinitionItem): DefinitionInput {
  const { namespace, key, ownerKind, workspaceId, defaultValue, raw } = item;
  return { namespace, key, ownerKind, workspaceId, schema: raw.schemaJson as SettingValueSchema,
    defaultValue, scopes: Number(raw.scopes), secret: Boolean(raw.secret ?? false) };
}

/** Op-specific fields are forwarded only when present, so CMS defaults still apply to omitted ones. */
const OPTIONAL_OP_FIELDS = ["newNamespace", "newKey", "schemaJson", "coercionJson"] as const;
type OptionalOpFields = Pick<DefinitionOpRequestItem, (typeof OPTIONAL_OP_FIELDS)[number]>;

function toOpItem(item: ParsedDefinitionItem): DefinitionOpRequestItem {
  const { namespace, key, workspaceId, defaultValue, raw } = item;
  const present = OPTIONAL_OP_FIELDS.filter((field) => raw[field] !== undefined).map((field) => [field, raw[field]]);
  return { namespace, key, workspaceId, defaultJson: defaultValue, ...(Object.fromEntries(present) as OptionalOpFields) };
}

/** Adapt the ledger through CMS tenant/principal disclosure rules, returning names and cursors only.
 * @complexity O(1) setup; collect is O(page size), with namespace lookup per visible revision.
 * @example createCmsSettingsChangeFeed({ repo });
 */
export function createCmsSettingsChangeFeed(required: { repo: SettingsRepoPort }): SettingsChangeFeed {
  const { repo } = required;
  return {
    head: () => repo.maxRevisionSeq(),
    collect: async ({ sinceSeq, limit, viewer }) => {
      const revisions = await repo.listRevisionsSince({ sinceSeq, limit, workspaceId: viewer.workspaceId });
      // Resolve afresh each batch: a rename must never leave a stale namespace cached forever.
      const batch = await collectChangedNamespaces({ revisions, viewer, resolveNamespace: async ({ settingId }) =>
        (await repo.findDefinitionBySettingId({ settingId }))?.namespace ?? null });
      return { ...batch, examinedCount: revisions.length };
    },
  };
}
