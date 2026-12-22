import type { IdGenerator } from "@jini-ai/core/primitives";
import type { Clock, Result } from "@jini-ai/core/primitives";
/**
 * @file Content-types' half of the agent-tool authorization wiring: maps `agent-tools.ts`'s catalog entries onto the
 * `write-service.ts`/`lifecycle.ts` functions the admin HTTP routes call, as `ToolRegistration`s.
 *
 * Colocated with the domain rather than in `assistant/`, so the knowledge this file depends on —
 * which domain function each tool id runs, and therefore what it actually costs — lives next to
 * those functions. `assistant/tool-registrations.ts` only assembles what every domain returns.
 *
 * Scope: the collection mutations, their compatibility names, and the read-only
 * `collections_content_type_list`. `collections_plan_cleanup`/`collections_execute_cleanup` are
 * declared unwired — the destructive token-gated ceremony, whose mapping is deferred per this
 * catalog's own deferred list. `ToolRegistry.list()` will not show them, which is intentional: no silent stub
 * registrations that could look like a bug if ever actually invoked.
 *
 * `ToolPolicy.authorize` is a pass-through for every entry here (see `buildDomainRegistrations`).
 * For mutations, that is the "one evaluator" rule: each domain entrypoint —
 * `registerContentType`, `updateContentTypeFields` (`write-service.ts`), `deprecateContentType`,
 * `reactivateContentType`, `tombstoneContentType` (`lifecycle.ts`) — first calls the shared
 * `admin.collections.manage` authorization helper, which returns `ForbiddenError` before any
 * repo read, repo write, or index-provisioner call, and
 * `admin.collections.manage` is exactly what each of the mutation catalog entries declares under
 * `authorization.permission`. `assistant/__tests__/tool-registrations.authorization.test.ts` drives
 * all mutations through a denying `authorize` and asserts each refuses and writes nothing, deriving its
 * expectations from the catalog itself — so a future tool wired here whose handler does NOT
 * self-enforce fails rather than silently inheriting the pass-through.
 *
 * The listing handler checks `admin.collections.read` before calling the injected read port,
 * matching the HTTP listing route's authorization order.
 */
import type { AuthorizeFn, OutboxPort } from "@jini-ai/core/contracts/events";
import { AGENT_TOOL_PRINCIPAL_KIND, buildDomainRegistrations, decorateWithSchema, fromResult, indexCatalogById, optionalOneOf, requireInputRecord, requireNoInput, requireNumber, requireString } from "@jini-ai/core/registration-kit";
import type { AgentToolSideEffect, DerivedRiskByToolId, ToolHandler, ToolRegistration } from "@jini-ai/core";
import { ToolInputError } from "@jini-ai/core/tool-input-errors";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/core/tool-permissions";
import { contentTypesAgentToolCatalog, collectionAvailabilityActions } from "./agent-tools.js";
import { parseContentTypeFieldDefs } from "./field-defs.js";
import { listContentTypes, type ContentTypeListPort } from "./list.js";
import { deprecateContentType, reactivateContentType, tombstoneContentType, type LifecycleTransitionInput, type TeardownIndexProvisionerPort } from "./lifecycle.js";
import { toContentTypeOutbox } from "./repo.memory.js";
import type { ContentTypeFieldDef, ContentTypeRecord } from "./types.js";
import { registerContentType, updateContentTypeFields, type ContentTypeRepoPort, type IndexProvisionerPort } from "./write-service.js";

const MUTATES_DURABLE_STATE = "mutates-durable-state";


const CATALOG_BY_ID = indexCatalogById({ catalog: contentTypesAgentToolCatalog });

/**
 * The exact slice of the route-deps bag Content-Types' tool handlers read. Declared structurally
 * (rather than importing `server/routes/types`'s `RouteDeps`) so this module carries no back-edge
 * into the composition root. `server/routes/*` satisfies this structurally by passing its existing
 * `RouteDeps` object with the kernel clock/ID contracts.
 */
export interface ContentTypesToolDeps {
  authorize: AuthorizeFn;
  workspaceId: string;
  clock: Clock;
  idGen: IdGenerator;
  outbox: OutboxPort;
  contentTypeRepo: ContentTypeRepoPort & ContentTypeListPort;
  contentTypeIndexProvisioner: IndexProvisionerPort & TeardownIndexProvisionerPort;
  /** The same host route policy applied to direct content-type registration. */
  reservedContentTypeKeys?: ReadonlySet<string>;
}

/** Descriptors for the 2 cleanup tools this pass does not wire — see file header. */
const UNWIRED_CONTENT_TYPES_TOOL_IDS: ReadonlySet<string> = new Set(["collections_plan_cleanup", "collections_execute_cleanup"]);

/**
 * This wiring layer's OWN risk classification, authored from what each handler below actually
 * calls — deliberately a second, independent source rather than a read of the catalog's own
 * `sideEffects` field. See `DerivedRiskByToolId` in the kit for why that independence matters.
 */
export const contentTypesDerivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map<string, AgentToolSideEffect>([
  // -> repo.listByWorkspace: one read, no write of any kind.
  ["collections_content_type_list", "none"],
  // -> registerContentType (write-service.ts): repo.save + appendRevision in one tx.
  ["collections_content_type_define", MUTATES_DURABLE_STATE],
  // -> updateContentTypeFields (write-service.ts): full field-schema replace + index transitions.
  ["collections_content_type_update_fields", MUTATES_DURABLE_STATE],
  // -> deprecateContentType (lifecycle.ts): status flip + revision.
  ["collections_content_type_deprecate", MUTATES_DURABLE_STATE],
  // -> reactivateContentType (lifecycle.ts): status flip + revision.
  ["collections_content_type_reactivate", MUTATES_DURABLE_STATE],
  // Dispatches one of the two reversible lifecycle transitions above.
  ["collection_type_set_availability", MUTATES_DURABLE_STATE],
  // -> tombstoneContentType (lifecycle.ts): one-way terminal transition that tears down every
  //    provisioned index BEFORE persisting the flip. The heaviest of the five.
  ["collections_content_type_tombstone", MUTATES_DURABLE_STATE],
]);

/**
 * Validates `input.fields` through the SAME boundary parser the admin HTTP routes use
 * (`field-defs.ts`), then re-throws any rejection with the tool's published `inputSchema` appended.
 *
 * The appended schema is the error-recovery half of the contract: a model that gets back only
 * "fields[0].queryable must be a boolean" has to guess the rest of the shape, whereas one that
 * gets the schema alongside it can correct the call in a single turn.
 *
 * @complexity O(f) in the field count, delegated to the parser.
 * @overallScore 100
 */
function requireFields(input: Record<string, unknown>, toolId: string): ContentTypeFieldDef[] {
  const parsed = parseContentTypeFieldDefs({ value: input.fields });
  if (parsed.ok) return parsed.value;
  throw decorateWithSchema({ toolId, catalog: CATALOG_BY_ID, message: parsed.error.message });
}

/** What a content-type tool returns to the model — see {@link toContentTypeView}. */
interface ContentTypeToolView {
  key: string;
  label: string;
  status: ContentTypeRecord["status"];
  version: number;
  fields: ContentTypeFieldDef[];
  tombstonedAt?: string | null;
}

/**
 * Projects a `ContentTypeRecord` into the explicit model-facing shape, instead of returning the
 * domain record verbatim.
 *
 * Two reasons this is a named projection rather than a pass-through. `workspaceId` is dropped: the
 * agent is already scoped to one workspace it did not choose and cannot change, so echoing the id
 * back spends model attention on a value that can never inform a decision. And an explicit view
 * means a future field added to `ContentTypeRecord` — for a plugin, an internal counter, an
 * operator note — does not silently begin flowing to the model as a side effect of a domain change.
 *
 * `version` is deliberately kept: every mutating tool requires `expectedVersion`, so the model
 * needs the post-write value to make a correct follow-up call without re-reading.
 *
 * @param record - The content type as the domain returned it.
 * @returns The model-facing view. `tombstonedAt` is present only when set, so an active type's
 * payload carries no always-null key.
 * @complexity O(f) in the field count (the array is copied so the caller cannot alias domain state).
 * @overallScore 100
 */
function toContentTypeView(record: ContentTypeRecord): ContentTypeToolView {
  const view: ContentTypeToolView = {
    key: record.key,
    label: record.label,
    status: record.status,
    version: record.version,
    fields: [...record.fields],
  };
  if (record.tombstonedAt) view.tombstonedAt = record.tombstonedAt;
  return view;
}

function fromContentTypeResult(
  fn: () => Promise<{ ok: true; value: { contentType: ContentTypeRecord } } | { ok: false; error: Error }>,
): Promise<{ contentType: ContentTypeToolView }> {
  return fromResult({ fn: fn }).then(({ contentType }) => ({ contentType: toContentTypeView(contentType) }));
}

function contentTypesDeps(routeDeps: ContentTypesToolDeps) {
  return {
    repo: routeDeps.contentTypeRepo,
    clock: routeDeps.clock,
    ids: routeDeps.idGen,
    authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }),
    // Widened through `toContentTypeOutbox`, as `entries/tool-registrations.ts` does: the domain
    // enqueues only `{name,payload}`, but `routeDeps.outbox` is the real `core/ports` port whose
    // `DomainEvent` requires `id`/`workspaceId`/`occurredAt`. Passing it through raw typechecked (method
    // bivariance) yet delivered events with none of the three.
    outbox: toContentTypeOutbox(routeDeps),
    indexProvisioner: routeDeps.contentTypeIndexProvisioner,
    ...(routeDeps.reservedContentTypeKeys !== undefined ? { reservedKeys: routeDeps.reservedContentTypeKeys } : {}),
  };
}

/** Builds the common tool handler for a content-type lifecycle transition. */
function contentTypeLifecycleHandler(
  { routeDeps, transition }: { routeDeps: ContentTypesToolDeps; transition: (required: { deps: ReturnType<typeof contentTypesDeps>; input: LifecycleTransitionInput }) => Promise<Result<{ contentType: ContentTypeRecord }, Error>> },
  _optional: Record<string, never> = {},
): ToolHandler {
  return async (ctx) => {
    const input = requireInputRecord({ input: ctx.input });
    return fromContentTypeResult(() => transition({
      deps: contentTypesDeps(routeDeps),
      input: {
        actorId: ctx.principal.id, principalKind: AGENT_TOOL_PRINCIPAL_KIND,
        workspaceId: routeDeps.workspaceId, key: requireString({ input, key: "key" }),
        expectedVersion: requireNumber({ input, key: "expectedVersion" }),
      },
    }));
  };
}

function collectionAvailabilityHandlers(routeDeps: ContentTypesToolDeps): Record<string, ToolHandler> {
  const transitions = {
    deprecate: contentTypeLifecycleHandler({ routeDeps, transition: deprecateContentType }),
    reactivate: contentTypeLifecycleHandler({ routeDeps, transition: reactivateContentType }),
  };
  return {
    collections_content_type_deprecate: transitions.deprecate,
    collections_content_type_reactivate: transitions.reactivate,
    collection_type_set_availability: async ctx => {
      const action = optionalOneOf({ input: requireInputRecord({ input: ctx.input }), key: "action", values: collectionAvailabilityActions });
      // A direct caller can bypass schema validation, and this operation has no safe default.
      if (action === undefined) throw new ToolInputError({ message: "Choose deprecate or reactivate for action." });
      return transitions[action](ctx);
    },
  };
}

function createContentTypeDefinitionHandler(routeDeps: ContentTypesToolDeps): ToolHandler {
  return async (ctx) => {
      const input = requireInputRecord({ input: ctx.input });
      return fromContentTypeResult(() =>
        registerContentType({
          deps: contentTypesDeps(routeDeps),
          input: {
            actorId: ctx.principal.id,
            principalKind: AGENT_TOOL_PRINCIPAL_KIND,
            workspaceId: routeDeps.workspaceId,
            key: requireString({ input, key: "key" }),
            label: requireString({ input, key: "label" }),
            fields: requireFields(input, "collections_content_type_define"),
          },
        }),
      );
    };
}

export function buildContentTypesRegistrations(routeDeps: ContentTypesToolDeps): ToolRegistration[] {
  const handlers: Record<string, ToolHandler> = {
    collections_content_type_list: async (ctx) => {
      requireNoInput({ input: ctx.input });
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "admin.collections.read" }, { entityType: "content-type" });
      const { items } = await listContentTypes({ repo: routeDeps.contentTypeRepo, workspaceId: routeDeps.workspaceId });
      return { contentTypes: items.map(toContentTypeView) };
    },
    collections_content_type_define: createContentTypeDefinitionHandler(routeDeps),
    collections_content_type_update_fields: async (ctx) => {
      const input = requireInputRecord({ input: ctx.input });
      return fromContentTypeResult(() =>
        updateContentTypeFields({
          deps: contentTypesDeps(routeDeps),
          input: {
            actorId: ctx.principal.id,
            principalKind: AGENT_TOOL_PRINCIPAL_KIND,
            workspaceId: routeDeps.workspaceId,
            key: requireString({ input, key: "key" }),
            fields: requireFields(input, "collections_content_type_update_fields"),
            expectedVersion: requireNumber({ input, key: "expectedVersion" }),
          },
        }, { signal: ctx.signal }),
      );
    },
    ...collectionAvailabilityHandlers(routeDeps),
    collections_content_type_tombstone: contentTypeLifecycleHandler({ routeDeps, transition: tombstoneContentType }),
  };

  return buildDomainRegistrations({
    domain: "content-types",
    catalogModule: "features/content-types/agent-tools.ts",
    catalog: CATALOG_BY_ID,
    handlers,
    derivedRisk: contentTypesDerivedRisk,
  }, { unwiredToolIds: UNWIRED_CONTENT_TYPES_TOOL_IDS });
}
