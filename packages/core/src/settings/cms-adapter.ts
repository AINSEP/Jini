import { getEffective, resolveDefinition, type DefinitionInput } from "./settings.js";
import { registerDefinitions, type SettingsWriteServiceDeps } from "./write-service.js";
import { set, clear } from "./write-values.js";
import { resetNamespace } from "./write-reset.js";
import { NON_REGISTER_DEFINITION_OPS, parseNonRegisterDefinitionOp, type DefinitionOpRequestItem } from "./definitions-dispatch.js";
import { collectChangedNamespaces } from "./change-feed.js";
import type { SettingsRepoPort } from "./ports.js";
import type { SettingOwnerKind, SettingValueSchema } from "./types.js";
import type { JsonValue } from "../primitives/index.js";
import type { SettingsService, SettingsPermissions, SettingsChangeFeed, DefinitionResult } from "./route-policy.js";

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
 * Bind the CMS ledger and write chokepoint without copying their domain logic.
 * Effective reads scan definitions and resolve each namespace key; mutations inherit CMS transactions/errors.
 * @complexity O(1) setup. Per operation: O(definitions + keys) reads, or O(batch size) writes.
 * @example createCmsSettingsService({ deps: cmsPorts, permissions });
 */
export function createCmsSettingsService(required: {
  deps: SettingsWriteServiceDeps; permissions: SettingsPermissions;
}): SettingsService {
  const { deps: original, permissions } = required;
  const deps = withHostPermissions({ original, permissions });
  const repo = deps.repo;
  const listDefinitions: SettingsService["listDefinitions"] = async ({ workspaceId }) => {
    const [platform, workspace] = await Promise.all([
      repo.listActiveDefinitions({ workspaceId: null }), repo.listActiveDefinitions({ workspaceId }),
    ]);
    return [...platform, ...workspace];
  };
  return {
    listDefinitions,
    effective: async ({ namespace, workspaceId, principalId }) => {
      const defs = await listDefinitions({ workspaceId });
      const keys = new Set(defs.filter((d) => d.namespace === namespace).map((d) => d.key));
      const data = [];
      for (const key of keys) {
        const result = await getEffective({ deps: { repo }, namespace, key, scopeContext: { workspaceId, principalId } });
        if (result) data.push({ key, value: result.value, sourceLayer: result.sourceLayer, defVersion: result.defVersion });
      }
      return data;
    },
    raw: async ({ namespace, key, workspaceId, principalId }) => {
      const definition = await resolveDefinition({ repo }, { namespace, key, workspaceId });
      if (!definition) return null;
      const settingId = definition.settingId;
      const records = await Promise.all([
        repo.getGlobalValue(settingId), repo.getWorkspaceValue({ workspaceId, settingId }),
        principalId ? repo.getUserValue({ workspaceId, principalId, settingId }) : Promise.resolve(null),
      ]);
      const values = records.map((r) => r?.state === "set" ? r.valueJson : null);
      return { key: `${namespace}.${key}`, global: values[0], workspace: values[1], user: values[2], default: definition.defaultValue };
    },
    set: (input) => set({ deps, input }),
    clear: (input) => clear({ deps, input }),
    reset: async (input) => {
      const definitions = await repo.listActiveDefinitions({ workspaceId: input.scope === "global" ? null : (input.workspaceId ?? input.authWorkspaceId ?? null) });
      const keys = definitions.filter((d) => d.namespace === input.namespace).map((d) => d.key);
      return resetNamespace({ deps, input, keysInNamespace: keys });
    },
    definitions: ({ items, callerPrincipalId, authWorkspaceId }) => applyDefinitions({ deps, items, callerPrincipalId, authWorkspaceId }),
  };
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
  const { namespace, key, ownerKind, workspaceId, defaultValue, raw } = item;
  const present = OPTIONAL_OP_FIELDS.filter((field) => raw[field] !== undefined).map((field) => [field, raw[field]]);
  return { namespace, key, ownerKind, workspaceId, defaultJson: defaultValue, ...(Object.fromEntries(present) as OptionalOpFields) };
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
