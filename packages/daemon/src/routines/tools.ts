import { buildDomainRegistrations, indexCatalogById, ToolInputError, type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolExecutionContext, type ToolExecutionOptions, type ToolRegistration } from "@jini-ai/core";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import type { HumanConfirmSpec } from "@jini-ai/core/contracts/site/human-confirm";

import { notConfirmedResult, type HumanConfirmOutcome } from "../surface-exchanges/human-confirm.js";
import { toolMetadata } from "@jini-ai/core/tool-metadata/routines";
import type { ChatDeleteSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { RoutineGrants } from "./types.js";
import { parseJobFields } from "./job-configuration.js";
import type { RoutineActor, RoutineCommandAvailability, RoutineCommands, RoutineCommandsRequired } from "./commands.js";

export const ROUTINE_LIST_TOOL_ID = "routine_list";
export const ROUTINE_CREATE_TOOL_ID = "routine_create";
export const ROUTINE_SET_ENABLED_TOOL_ID = "routine_set_enabled";
export const ROUTINE_DELETE_TOOL_ID = "routine_delete";
const DOMAIN = "routines";

/** The English keys double as the copy lookup keys; the host binds them to the operator's locale (`approvalText`). */
export type RoutineCopyKey = "Create routine" | "Pause routine" | "Resume routine" | "Delete routine" | "Schedule" | "Prompt" | "Agent" | "Model"
  | "Schedule availability depends on when this host is running.";
export type RoutineCopy = (required: { key: RoutineCopyKey }, optional?: Record<string, never>) => string;
/** Default copy: the English keys themselves. */
export const ROUTINE_TOOL_COPY: RoutineCopy = ({ key }) => key;

/** The English sentences of the tool results double as lookup keys, like the card's. `{detail}` is
 * replaced by the schedule validator's reason. */
export type RoutineMessageKey = "Nothing was changed." | "This routine changed since you looked. List routines again."
  | "No confirmation card could be shown here." | "That schedule is not valid: {detail}." | "check the time and timezone"
  | "A routine needs a name and a prompt." | "Pass the routine id, enabled and the revision from routine_list."
  | "Pass the routine id and the revision from routine_list.";
export type RoutineMessageCopy = (required: { key: RoutineMessageKey }, optional?: Record<string, never>) => string;

/** Which writes open a confirmation card. Each defaults to true. */
export interface RoutineCardOptions {
  /** A prompt-only routine. A job, spending or tool grants keep their approval either way. */
  readonly create?: boolean;
  readonly setEnabled?: boolean;
  readonly delete?: boolean;
}

function say(host: Pick<RoutineToolHost, "message">, key: RoutineMessageKey): string {
  return host.message ? host.message({ key }, {}) : key;
}

const ROUTINE_BLURB = "A routine runs an assistant task on a schedule.";
const SCHEDULE_SCHEMA = {
  type: "object",
  description: "hourly needs `minute` (0-59, a minute past the hour). daily and weekdays need `time` (HH:MM) and an IANA `timezone`. weekly also needs `weekday`. once needs an epoch millisecond `at` and timezone. cron needs an `expression` and timezone.",
  properties: {
    kind: { enum: ["hourly", "daily", "weekdays", "weekly", "once", "cron"] }, minute: { type: "integer" }, time: { type: "string" },
    at: { type: "integer" }, expression: { type: "string" },
    timezone: { type: "string" }, weekday: { type: "integer", minimum: 0, maximum: 6 },
  },
  required: ["kind"],
} as const;
function routineCatalog(permission: string, confirm: RoutineCardOptions = {}) {
  const authorization = { permission };
  const detail = { sideEffects: "mutates-durable-state" as const, authorization };
  return indexCatalogById<AgentToolDefinition>({ catalog: [
  { name: ROUTINE_LIST_TOOL_ID, purpose: "List the owner's scheduled routines and revisions.", description: `List the owner's routines with their current revision.
Use when: You need a routine ID, current revision, or schedule.
Don't use when: You already have the current revision and want to modify that routine.
Arguments: None.
Returns: The owner's scheduled routines, including their revisions.
Side effects: None.
Fails when: The caller cannot access the workspace's routines.`,
    sideEffects: "none" as const, authorization, inputSchema: { type: "object", additionalProperties: false, properties: {} } },
  { name: ROUTINE_CREATE_TOOL_ID, ...detail, description: `${confirm.create === false
    ? "Creates a routine. A job, spending or tool grants can still need the owner's confirmation."
    : "Creates a routine after the owner confirms a card."} ${ROUTINE_BLURB} Hourly schedules pick a minute past the hour; daily, weekdays and weekly schedules require a timezone.`,
    inputExample: { name: "Daily draft roundup", prompt: "Summarize the current draft posts.", schedule: { kind: "daily", time: "09:00", timezone: "America/Los_Angeles" } },
    inputSchema: { type: "object", additionalProperties: false, required: ["name", "schedule"],
      properties: {
        job: { type: "object", properties: { kind: { type: "string" }, input: {} }, required: ["kind", "input"], additionalProperties: false },
        spend: { type: ["object", "null"], properties: { autoPay: { type: "boolean" }, capMicros: { type: "integer" },
          currency: { type: "string" }, per: { enum: ["run", "day", "week", "month"] } }, required: ["autoPay"], additionalProperties: false },
        grants: { type: "object", required: ["actions"], additionalProperties: false, properties: { actions: { type: "array", maxItems: 20,
          description: "Tool calls the owner can approve for scheduled runs. Supply the tool ID and its complete input, including the destination. For eligible tools, varyingContent lists the host-supported content fields and maximum calls per run. Payments require a separate approval and a spending cap when using varyingContent.",
          items: { type: "object", required: ["toolId", "input"], additionalProperties: false, properties: {
            toolId: { type: "string" }, input: { type: "object" },
            varyingContent: { type: "object", required: ["fields", "maxCallsPerRun"], additionalProperties: false,
              properties: { fields: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 20 },
                maxCallsPerRun: { type: "integer", minimum: 1, maximum: 20 } } },
          } } } } },
        name: { type: "string" }, prompt: { type: "string" }, schedule: SCHEDULE_SCHEMA, agentId: { type: "string" }, model: { type: "string" } } } },
  { name: ROUTINE_SET_ENABLED_TOOL_ID, ...detail, description: `Pauses or resumes a routine${confirm.setEnabled === false ? "" : " after the owner confirms a card"}. Pass the \`revision\` from routine_list.`,
    inputExample: { id: "weekly-traffic-report", enabled: false, revision: 3 },
    inputSchema: { type: "object", additionalProperties: false, required: ["id", "enabled", "revision"],
      properties: { id: { type: "string" }, enabled: { type: "boolean" }, revision: { type: "integer" } } } },
  { name: ROUTINE_DELETE_TOOL_ID, ...detail, description: `Deletes a routine${confirm.delete === false ? "" : " after the owner confirms a card"}. Pass the \`revision\` from routine_list. An already running run is not stopped.`,
    inputExample: { id: "weekly-traffic-report", revision: 4 },
    inputSchema: { type: "object", additionalProperties: false, required: ["id", "revision"], properties: { id: { type: "string" }, revision: { type: "integer" } } } },
] });
}

type ScheduleValidator = (required: { schedule: never }, optional?: Record<string, never>) => void;
/** Who may see and use the tools: the live owner of this mounted workspace, resolved from the trusted principal only. */
type OwnerResolver = (required: { principalId: string }, optional?: Record<string, never>) => Promise<RoutineActor | null>;

export interface RoutineToolHost {
  commands: Pick<RoutineCommands, "list" | "get" | "create" | "setEnabled" | "delete">;
  /** Jini's `validateSchedule` (throws a plain Error); wrapped so the owner gets the sentence, not a stack. */
  validateSchedule: ScheduleValidator;
  resolveOwnerActor: OwnerResolver;
  /** Read live on every call: the lease or assistant switch can change while a card is open. */
  availability: () => RoutineCommandAvailability;
  copy: RoutineCopy;
  refusals: RoutineCommandsRequired["refusals"];
  /** Words the sentences of tool results; the English keys by default. */
  message?: RoutineMessageCopy;
  confirm?: RoutineCardOptions;
  /** Mark every routine these tools create as agent-created, prompt-only ones included. */
  markAgentCreated?: boolean;
}
type ConfirmRoutine = (required: {
  ctx: ToolExecutionContext; surfaces: ChatDeleteSurfaceDeps; spec: HumanConfirmSpec;
}, optional: ToolExecutionOptions) => Promise<HumanConfirmOutcome>;

export interface RoutineToolsRequired extends RoutineToolHost {
  requireHumanConfirm: ConfirmRoutine;
  permission: string;
}
export interface RoutineToolDeps { workspaceId: string; authorize: AuthorizeFn }

type Refusal = { error: string };
type Input = Record<string, unknown>;

const asText = (value: unknown): string | null => typeof value === "string" && value.trim() !== "" ? value : null;
const optionalText = (value: unknown): string | undefined => asText(value) ?? undefined;
const isStale = (error: unknown): boolean =>
  (error as { apiError?: { details?: { reason?: string } } } | null)?.apiError?.details?.reason === "ROUTINE_CHANGED";

/** The shared guards every handler runs before disclosing or writing anything. */
function makeGuards({ resolveOwnerActor, availability, refusals }: Pick<RoutineToolHost, "resolveOwnerActor" | "availability" | "refusals">) {
  /** Owner first (a non-owner learns nothing, not even readiness), then readiness. */
  return async function guard(ctx: ToolExecutionContext): Promise<{ actor: RoutineActor } | Refusal> {
    const actor = await resolveOwnerActor({ principalId: ctx.principal.id }, {});
    if (!actor) return { error: refusals.forbidden.message };
    const state = availability();
    if (state !== "ready") return { error: refusals[state].message };
    return { actor };
  };
}
type Guard = ReturnType<typeof makeGuards>;
const refused = (value: { actor: RoutineActor } | Refusal): value is Refusal => "error" in value;

type Flag = "created" | "changed" | "deleted";
type Answer = HumanConfirmOutcome | { confirmed: false; reason: "no-channel" };
/** A run with no card channel can ask no one: that is a no-change answer, not an error. Anything else propagates. */
function noChannelAnswer(error: unknown): Answer {
  if (error instanceof Error && error.message.includes("_NO_CONFIRMATION_CHANNEL")) return { confirmed: false, reason: "no-channel" };
  throw error;
}

/** Scheduling errors come back as one plain sentence; the card is never opened for an invalid schedule. */
function checkSchedule(host: Pick<RoutineToolHost, "validateSchedule" | "message">, schedule: unknown): string | null {
  try { host.validateSchedule({ schedule: schedule as never }, {}); return null; }
  catch (error) {
    const detail = error instanceof Error ? error.message : say(host, "check the time and timezone");
    return say(host, "That schedule is not valid: {detail}.").replace("{detail}", () => detail);
  }
}

function describeSchedule(schedule: unknown): string {
  const s = (schedule ?? {}) as Record<string, unknown>;
  // These kinds carry their own time representation instead of a preset time.
  if (s.kind === "once" && typeof s.at === "number" && Number.isFinite(s.at)) return `Once on ${new Date(s.at).toISOString()} (${String(s.timezone)})`;
  if (s.kind === "cron") return `Cron ${String(s.expression)} (${String(s.timezone)})`;
  if (s.kind === "hourly") return `Every hour at ${String(s.minute).padStart(2, "0")} minutes past`;
  const days = s.kind === "weekdays" ? "weekdays" : s.kind === "weekly" ? `every ${String(s.weekday)}` : "every day";
  return `${days} at ${String(s.time)} (${String(s.timezone)})`;
}

type CardFields = Pick<HumanConfirmSpec, "errorCode" | "title" | "description" | "details" | "confirmLabel" | "danger">;
type ApprovalCardRow = { name?: string; prompt?: string; job?: unknown; spend?: unknown; grants?: RoutineGrants | null; schedule?: unknown; agentId?: string | null | undefined; model?: string | null | undefined };

function actionGrantDetail({ toolId, input, varyingContent }: NonNullable<RoutineGrants["actions"]>[number], allowContentChanges: boolean) {
  const call = `${toolId} ${JSON.stringify(input)}`;
  if (!varyingContent) return { label: "Runs once per scheduled run without asking", value: call };
  const { maxCallsPerRun, fields } = varyingContent;
  const content = allowContentChanges ? `These fields may change during a run: ${JSON.stringify(fields)}.` : "Any input change needs approval.";
  return { label: `Up to ${maxCallsPerRun} calls per scheduled run`, value: `${call}\n${content}` };
}

function grantDetails(grants: RoutineGrants | null | undefined): CardFields["details"] {
  return [
    ...(grants?.browser === "full" ? [{ label: "Browser access", value: "This job can act on web pages, including checkout pages. The spending cap does not cover purchases made in the browser." }] : []),
    ...(grants?.actions ?? []).map(action => actionGrantDetail(action, grants?.allowContentChanges !== false)),
  ];
}

/** Card body: the facts the owner is approving, in their language through `copy`. */
function cardFields({ copy, title, row, danger = false }: { copy: RoutineCopy; title: RoutineCopyKey; row: ApprovalCardRow; danger?: boolean }): CardFields {
  const label = (key: RoutineCopyKey) => copy({ key }, {});
  return {
    errorCode: "ROUTINES", title: label(title), confirmLabel: label(title), danger,
    description: `${row.name ?? ""}\n${label("Schedule availability depends on when this host is running.")}`.trim(),
    details: [
      { label: label("Schedule"), value: describeSchedule(row.schedule) }, { label: label("Prompt"), value: row.prompt ?? "" },
      ...(row.job ? [{ label: "Job", value: JSON.stringify(row.job) }] : []),
      ...(row.spend ? [{ label: "Spending", value: JSON.stringify(row.spend) }] : []),
      ...grantDetails(row.grants),
      { label: label("Agent"), value: row.agentId ?? "Default" }, { label: label("Model"), value: row.model ?? "Default" },
    ],
  };
}

/** Read the exact row the owner will see; a revision that already moved is refused before any card. */
async function readShownRow({ host, actor, id, revision }: { host: RoutineToolHost; actor: RoutineActor; id: string; revision: number }): Promise<{ row: ApprovalCardRow } | Refusal> {
  const found = await host.commands.get({ actor, id }, {});
  if (!found.ok) return { error: found.message };
  const row = found.routine;
  return row.revision === revision ? { row } : { error: say(host, "This routine changed since you looked. List routines again.") };
}

type Tools = { host: RoutineToolHost; requireHumanConfirm: ConfirmRoutine; guard: Guard; surfaces: ChatDeleteSurfaceDeps };
type Call = { ctx: ToolExecutionContext; options: ToolExecutionOptions };

/**
 * After the card: not confirmed means nothing changed; confirmed means the owner must STILL be the
 * owner and the host still ready (revoked or parked while the card was open) before the write.
 */
async function settle({ host, guard }: Pick<Tools, "host" | "guard">, { ctx, answer, flag }: { ctx: ToolExecutionContext; answer: Answer; flag: Flag }): Promise<{ actor: RoutineActor } | Record<string, unknown>> {
  if (!answer.confirmed) {
    if (answer.reason === "no-channel") {
      return { [flag]: false, cancelled: false, note: `${say(host, "No confirmation card could be shown here.")} ${say(host, "Nothing was changed.")}` };
    }
    return { [flag]: false, ...notConfirmedResult(answer) };
  }
  const again = await guard(ctx);
  return refused(again) ? { [flag]: false, cancelled: false, note: `${again.error} ${say(host, "Nothing was changed.")}` } : again;
}
const proceed = (value: object): value is { actor: RoutineActor } => "actor" in value;

/** Store refusals: stale is one plain sentence and is never retried; everything else propagates unchanged. */
function writeFailure(host: Pick<RoutineToolHost, "message">, error: unknown): Refusal {
  if (isStale(error)) return { error: say(host, "This routine changed since you looked. List routines again.") };
  throw error;
}

async function listHandler({ host, guard }: Tools, { ctx }: Call) {
  const checked = await guard(ctx);
  if (refused(checked)) return checked;
  const result = await host.commands.list({ actor: checked.actor }, {});
  return result.ok ? { routines: result.routines, availability: result.availability } : { error: result.message };
}

type CreateToolDraft = ApprovalCardRow & {
  name: string; prompt: string; schedule: unknown; agentId: string | undefined; model: string | undefined;
};

async function confirmCreation({ tools, ctx, options, draft }: { tools: Tools; ctx: ToolExecutionContext; options: ToolExecutionOptions; draft: ApprovalCardRow }) {
  const { host, requireHumanConfirm, surfaces, guard } = tools;
  const answer = await requireHumanConfirm({ ctx, surfaces, spec: { toolId: ROUTINE_CREATE_TOOL_ID, ...cardFields({ copy: host.copy, title: "Create routine", row: draft }) } }, options).catch(noChannelAnswer);
  return settle({ host, guard }, { ctx, answer, flag: "created" });
}

function creationResult(result: Awaited<ReturnType<RoutineCommands["create"]>>) {
  return result.ok ? { created: true, routine: result.routine } : { created: false, error: result.message, code: result.reason };
}

async function commitCreation({ tools, ctx, options, draft, actor }: {
  tools: Tools; ctx: ToolExecutionContext; options: ToolExecutionOptions; draft: CreateToolDraft; actor: RoutineActor;
}) {
  const confirm = () => confirmCreation({ tools, ctx, options, draft });
  const provenance = tools.host.markAgentCreated ? { createdByKind: "agent" as const } : {};
  // Spending and tool grants are never created without their card.
  if (!draft.job && !draft.spend && !draft.grants && tools.host.confirm?.create === false) {
    return creationResult(await tools.host.commands.create({ actor, draft }, provenance));
  }
  // Legacy prompt jobs keep the existing confirmation contract. Generic jobs use the kind's policy.
  if (!draft.job) {
    const allowed = await confirm();
    return proceed(allowed) ? creationResult(await tools.host.commands.create({ actor: allowed.actor, draft }, provenance)) : allowed;
  }
  let declined: Record<string, unknown> | undefined;
  const result = await tools.host.commands.create({ actor, draft }, { ...provenance, agent: { approve: async () => {
    const allowed = await confirm();
    if (proceed(allowed)) return allowed.actor.principalId === actor.principalId && allowed.actor.workspaceId === actor.workspaceId;
    declined = allowed;
    return false;
  } } });
  return declined ?? creationResult(result);
}

async function createHandler(tools: Tools, { ctx, options }: Call) {
  const checked = await tools.guard(ctx);
  if (refused(checked)) return { created: false, ...checked };
  const input = ctx.input as Input;
  const name = asText(input.name); const prompt = asText(input.prompt);
  if (!name || (!prompt && input.job == null)) return { created: false, error: say(tools.host, "A routine needs a name and a prompt.") };
  const invalid = checkSchedule(tools.host, input.schedule);
  if (invalid) return { created: false, error: invalid };
  const fields = parseJobFields(input);
  if (!fields.ok) {
    // The validator provides the public refusal and its code as structured data.
    const { error: refusal } = fields;
    return { created: false, error: refusal.message, code: refusal.code };
  }
  const draft = { ...fields.value, name, prompt: prompt ?? "", schedule: input.schedule, agentId: optionalText(input.agentId), model: optionalText(input.model) };
  return commitCreation({ tools, ctx, options, draft, actor: checked.actor });
}

/** The id and revision a pause/resume/delete names, or null when the model left either out. */
function readTarget(input: Input): { id: string; revision: number } | null {
  const id = asText(input.id);
  return id && typeof input.revision === "number" && Number.isSafeInteger(input.revision) ? { id, revision: input.revision } : null;
}

/** Shows the row the owner will approve, unless the host turned that card off. Returns the actor to
 * write as, or the tool result when nothing is to be written. */
async function allowWrite({ tools, ctx, options, actor, target, card }: {
  tools: Tools; ctx: ToolExecutionContext; options: ToolExecutionOptions; actor: RoutineActor;
  target: { id: string; revision: number };
  card: { enabled: boolean; toolId: string; title: RoutineCopyKey; flag: Flag; danger?: boolean; deletes?: true };
}): Promise<{ actor: RoutineActor } | Record<string, unknown>> {
  const { host, requireHumanConfirm, surfaces, guard } = tools;
  if (!card.enabled) return { actor };
  const shown = await readShownRow({ host, actor, ...target });
  if ("error" in shown) return { [card.flag]: false, ...shown };
  const spec = { toolId: card.toolId, ...cardFields({ copy: host.copy, title: card.title, row: shown.row, danger: card.danger ?? false }),
    ...(card.deletes && { deletes: true as const }) };
  const answer = await requireHumanConfirm({ ctx, surfaces, spec }, options).catch(noChannelAnswer);
  return settle({ host, guard }, { ctx, answer, flag: card.flag });
}

async function setEnabledHandler(tools: Tools, { ctx, options }: Call) {
  const { host } = tools;
  const checked = await tools.guard(ctx);
  if (refused(checked)) return { changed: false, ...checked };
  const input = ctx.input as Input; const target = readTarget(input);
  if (!target || typeof input.enabled !== "boolean") return { changed: false, error: say(host, "Pass the routine id, enabled and the revision from routine_list.") };
  const allowed = await allowWrite({ tools, ctx, options, actor: checked.actor, target, card: {
    enabled: host.confirm?.setEnabled !== false, toolId: ROUTINE_SET_ENABLED_TOOL_ID,
    title: input.enabled ? "Resume routine" : "Pause routine", flag: "changed",
  } });
  if (!proceed(allowed)) return allowed;
  try {
    const result = await host.commands.setEnabled({ actor: allowed.actor, id: target.id, enabled: input.enabled }, { expectedRevision: target.revision });
    return result.ok ? { changed: true, routine: result.routine } : { changed: false, error: result.message };
  } catch (error) { return { changed: false, ...writeFailure(host, error) }; }
}

async function deleteHandler(tools: Tools, { ctx, options }: Call) {
  const { host } = tools;
  const checked = await tools.guard(ctx);
  if (refused(checked)) return { deleted: false, ...checked };
  const target = readTarget(ctx.input as Input);
  if (!target) return { deleted: false, error: say(host, "Pass the routine id and the revision from routine_list.") };
  const allowed = await allowWrite({ tools, ctx, options, actor: checked.actor, target, card: {
    enabled: host.confirm?.delete !== false, toolId: ROUTINE_DELETE_TOOL_ID, title: "Delete routine", flag: "deleted", danger: true, deletes: true,
  } });
  if (!proceed(allowed)) return allowed;
  try {
    const result = await host.commands.delete({ actor: allowed.actor, id: target.id }, { expectedRevision: target.revision });
    return result.ok ? { deleted: true } : { deleted: false, error: result.message };
  } catch (error) { return { deleted: false, ...writeFailure(host, error) }; }
}

/** The discovery rule the BYOK surface applies per principal: the live owner of a ready workspace, and no one else. */
export function createRoutineToolDiscovery({ resolveOwnerActor, availability }: Pick<RoutineToolHost, "resolveOwnerActor" | "availability">, _optional = {}) {
  return {
    isVisible: async ({ principalId }: { principalId: string }, _inner: Record<string, never> = {}): Promise<boolean> =>
      availability() === "ready" && (await resolveOwnerActor({ principalId }, {})) !== null,
  };
}

/**
 * The `routines` domain contributor. Installed only when the host supplies the bound commands, so a
 * host without routines enabled never registers these four ids at all.
 * `surfaces` arrive at `build` (the guarded surfaces that include `assertAccessApprover`), exactly
 * like every other contributor, rather than at construction.
 */
export function contributeRoutineTools(required: RoutineToolsRequired, _optional = {}): ToolContributor<RoutineToolDeps, ChatDeleteSurfaceDeps> {
  const { requireHumanConfirm, permission, ...host } = required;
  const catalog = routineCatalog(permission, host.confirm);
  const routineDerivedRisk: DerivedRiskByToolId = new Map([
    [ROUTINE_LIST_TOOL_ID, "none"], [ROUTINE_CREATE_TOOL_ID, "mutates-durable-state"],
    [ROUTINE_SET_ENABLED_TOOL_ID, "mutates-durable-state"], [ROUTINE_DELETE_TOOL_ID, "mutates-durable-state"],
  ]);
  const guard = makeGuards(host);
  return {
    domain: DOMAIN, risk: routineDerivedRisk,
    build: (_deps, surfaces): ToolRegistration[] => {
      const tools: Tools = { host, requireHumanConfirm, guard, surfaces };
      const handlers = { [ROUTINE_LIST_TOOL_ID]: listHandler, [ROUTINE_CREATE_TOOL_ID]: createHandler,
        [ROUTINE_SET_ENABLED_TOOL_ID]: setEnabledHandler, [ROUTINE_DELETE_TOOL_ID]: deleteHandler };
      return buildDomainRegistrations({
        domain: DOMAIN, catalogModule: "routines/tools.ts", catalog, derivedRisk: routineDerivedRisk, metadata: toolMetadata,
        handlers: Object.fromEntries(Object.entries(handlers).map(([id, handler]) =>
          [id, async (ctx: ToolExecutionContext, options: ToolExecutionOptions = {}) => {
            if (!ctx.principal?.id) throw new ToolInputError({ message: `${id}: no signed-in principal.` });
            return handler(tools, { ctx, options });
          }])),
      }, { skipUnclassified: true });
    },
  };
}
