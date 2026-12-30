import { applyAssistantApprovalCopy, createApprovalHandler, createBatchApprovalHandler, declinedConfirmationResult, type ApprovalSteps, type HumanConfirmer, type RememberedApprovalPort, type ToolHandler } from '@jini-ai/core';
import { ToolInputError, type AccessApprovalDescription, type ApprovalCardReceipt, type ApprovalReceipt, type SurfaceExchange, type SurfaceEmitter, type SurfaceMessage, type ToolExecutionContext, type ToolExecutionOptions } from "@jini-ai/core";
import type { ChatDeleteSurfaceDeps, HumanConfirmSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { HumanConfirmSpec, HumanConfirmAlternative } from "@jini-ai/core/contracts/site/human-confirm";
import type { UIResource } from "@jini-ai/core/contracts/site/protocol-mcp-ui";
import type { RunApprovalEvidence } from '@jini-ai/protocol';
import { MCP_UI_ACTION_PLAN_META_KEY, type McpUiActionPlan } from '@jini-ai/protocol/mcp-ui';
import { approvedWithSchedule } from "../routines/action-gate.js";
import { recordRunApprovalEvidence, recordRunApprovalTiming } from "../run-approval-timing.js";
import { askOnce, classifyConfirmationAnswer, type ConfirmationOutcome } from "../surface-exchanges.js";

/** Keep the lease (signal, run, principal) but make its retry a no-op, so a late answer restores nothing. */
function withoutRestore(emit: SurfaceEmitter, _optional = {}): SurfaceEmitter {
  const lifetime = emit.exchangeLifetime;
  if (!lifetime) return emit;
  return Object.assign((emission: Parameters<SurfaceEmitter>[0]) => emit(emission), { exchangeLifetime: { ...lifetime, retry: async () => {} } });
}

/** The params key an alternative's `choice` rides under. */
export const HUMAN_CONFIRM_CHOICE_PARAM = "choice";

/**
 * {@link ConfirmationOutcome}, plus which offered alternative the person clicked. `choice` is set
 * only on a confirm made through an alternative that was actually on the card.
 */
export type HumanConfirmOutcome = { confirmed: true; choice?: string; respondedBy?: "agent" | "human" } | Extract<ConfirmationOutcome, { confirmed: false }>;

/** An access grant or a card that offers a choice needs the person's own answer every time. */
function answeredBySchedule({ ctx, spec }: { ctx: ToolExecutionContext; spec: HumanConfirmSpec }): boolean {
  if (spec.humanOnly || ctx.signal.aborted || spec.access || spec.alternatives?.length) return false;
  return approvedWithSchedule({ run: ctx.run, executionId: ctx.executionId, toolId: spec.toolId, input: ctx.input });
}

/** The person's "delete without asking" setting answers delete cards only. A card that must be
 * answered by the person, changes access, or offers a choice is still shown. */
async function answeredByDeleteSetting({ ctx, spec }: { ctx: ToolExecutionContext; spec: HumanConfirmSpec }): Promise<boolean> {
  if (spec.humanOnly || ctx.signal.aborted || spec.access || spec.alternatives?.length) return false;
  return await ctx.deletesWithoutAsking?.(spec.deletes ? { cardDeletes: true } : {}) ?? false;
}

/** Whether this is an unattended delete the setting answers; any other unattended call is refused.
 * @throws {ToolInputError} when nobody is watching and the setting does not answer the card. */
async function admitUnattendedDelete({ ctx, spec }: { ctx: ToolExecutionContext; spec: HumanConfirmSpec }): Promise<boolean> {
  // A headless run cannot receive a new human decision through an exchange. Only the person's delete
  // setting, chosen ahead of time, can answer it.
  if (ctx.run.unattended !== true) return false;
  if (await answeredByDeleteSetting({ ctx, spec })) return true;
  throw new ToolInputError({ message: 'Nobody is watching this run. Use this tool from a chat where someone can approve the action.' });
}

/** Whether the schedule or the delete setting already answered, so no card is shown. */
async function answeredAhead({ ctx, spec, unattendedDelete }: { ctx: ToolExecutionContext; spec: HumanConfirmSpec; unattendedDelete: boolean }): Promise<boolean> {
  const scheduled = answeredBySchedule({ ctx, spec });
  if (!scheduled && (unattendedDelete || await answeredByDeleteSetting({ ctx, spec }))) return true;
  recordConfirmationPolicy({ ctx, toolId: spec.toolId, scheduled });
  return scheduled;
}

/** Carries the chosen alternative only when the card really offered it. O(alternatives). */
function confirmedOutcome({ answer, spec }: { answer: Extract<SurfaceMessage, { status: "received" }>; spec: HumanConfirmSpec }): HumanConfirmOutcome {
  // The exchange marks agent responses explicitly and uses the signed-in person as its default.
  if (spec.humanOnly && answer.respondedBy === "agent") return { confirmed: false, reason: "declined" };
  const choice = answer.params[HUMAN_CONFIRM_CHOICE_PARAM];
  const offered = spec.alternatives?.some(alternative => alternative.choice === choice);
  const respondedBy = spec.humanOnly ? "human" : answer.respondedBy;
  return { confirmed: true, ...(offered && typeof choice === "string" && { choice }), ...(respondedBy && { respondedBy }) };
}

/**
 * Shows the confirmation dialog and waits for the human's answer.
 *
 * @throws {ToolInputError} `<errorCode>_NO_CONFIRMATION_CHANNEL` when the call has no
 *   `emitSurface` (a headless run): no human can be asked, so nothing runs.
 * @returns Fail-closed: only an explicit confirm click is `{ confirmed: true }`.
 * @complexity O(d) card rendering time/space for d detail bytes, two injected grant reads for
 * permanent-delete tools, plus the wait for the human.
 */
export async function requireHumanConfirm(
  { ctx, surfaces, spec, requireDeleteGrant, render }: { ctx: ToolExecutionContext; surfaces: HumanConfirmSurfaceDeps; spec: HumanConfirmSpec; requireDeleteGrant: (required: { surfaces: ChatDeleteSurfaceDeps; toolId: string; principalId: string }) => Promise<void>; render: (required: { spec: HumanConfirmSpec; exchange: ReturnType<ChatDeleteSurfaceDeps["surfaceExchanges"]["open"]>; alternatives: readonly HumanConfirmAlternative[] }) => UIResource },
  { emitSurface }: ToolExecutionOptions = {},
): Promise<HumanConfirmOutcome> {
  const unattendedDelete = await admitUnattendedDelete({ ctx, spec });
  await requireDeleteGrant({ surfaces, toolId: spec.toolId, principalId: ctx.principal.id });
  await requireAccessApprover({ surfaces, principalId: ctx.principal.id, toolId: spec.toolId, access: spec.access });
  if (await answeredAhead({ ctx, spec, unattendedDelete })) return { confirmed: true };
  if (!emitSurface) {
    throw new ToolInputError({ message: `${spec.errorCode}_NO_CONFIRMATION_CHANNEL: ${spec.toolId}: this execution context has no interactive ` +
        "confirmation channel (no emitSurface), so a human cannot approve this action here. Nothing was changed." });
  }
  // An abort listener cannot observe an event that already fired. Refuse before opening an
  // exchange so a completed run never creates a new card or waits for its idle deadline.
  if (ctx.signal.aborted) return { confirmed: false, reason: "abandoned" };
  const exchange = openConfirmation({ ctx, surfaces, spec, emitSurface });
  const alternatives = spec.alternatives ?? [];

  const closeOnAbort = () => exchange.close({});
  ctx.signal.addEventListener("abort", closeOnAbort, { once: true });
  let card: UIResource | undefined;
  const note = (result: HumanConfirmOutcome): HumanConfirmOutcome => {
    ctx.noteApprovalCard?.(approvalCardReceipt({ spec, card, outcome: result }));
    return result;
  };
  try {
    const answer = await askConfirmation({ ctx, surfaces, spec, exchange, render: () => card = render({ spec: applyAssistantApprovalCopy({ spec, input: ctx.input, assistantApproval: ctx.assistantApproval }), exchange, alternatives }) });
    const outcome = classifyConfirmationAnswer({ answer });
    if (!outcome.confirmed) return note(outcome);
    if (answer.status !== "received") return outcome;
    await requireAccessApprover({ surfaces, principalId: ctx.principal.id, toolId: spec.toolId, access: spec.access });
    // A revoke while the human reads the card takes effect before the domain effect resumes.
    await requireDeleteGrant({ surfaces, toolId: spec.toolId, principalId: ctx.principal.id });
    return note(confirmedOutcome({ answer, spec }));
  } finally {
    ctx.signal.removeEventListener("abort", closeOnAbort);
  }
}

type CardButton = { readonly id: string; readonly label: string };

/** The buttons the rendered card really carries (its action plan), else the labels it was asked to draw. */
function cardButtons({ spec, card }: { spec: HumanConfirmSpec; card: UIResource | undefined }): readonly CardButton[] {
  const plan = card?.resource._meta?.[MCP_UI_ACTION_PLAN_META_KEY] as McpUiActionPlan | undefined;
  if (plan) return plan.actions;
  const cancel = spec.cancelLabel === undefined ? [] : [{ id: "cancel", label: spec.cancelLabel }];
  return [{ id: "confirm", label: spec.confirmLabel }, ...(spec.alternatives ?? []), ...cancel];
}

/** The id of the button that gave this answer; none when nobody answered. */
function pressedButtonId({ spec, outcome }: { spec: HumanConfirmSpec; outcome: HumanConfirmOutcome }): string | undefined {
  if (!outcome.confirmed) return outcome.reason === "declined" ? "cancel" : undefined;
  return spec.alternatives?.find(alternative => alternative.choice === outcome.choice)?.id ?? "confirm";
}

/** @complexity O(b) in buttons. */
function approvalCardReceipt({ spec, card, outcome }: { spec: HumanConfirmSpec; card: UIResource | undefined; outcome: HumanConfirmOutcome }): ApprovalCardReceipt {
  const buttons = cardButtons({ spec, card });
  const id = pressedButtonId({ spec, outcome });
  const pressed = buttons.find(button => button.id === id)?.label;
  return {
    decision: outcome.confirmed ? "confirmed" : outcome.reason,
    buttons: buttons.map(button => button.label),
    ...(pressed === undefined ? {} : { pressed }),
  };
}

async function askConfirmation({ ctx, surfaces, spec, exchange, render }: {
  ctx: ToolExecutionContext;
  surfaces: HumanConfirmSurfaceDeps;
  spec: HumanConfirmSpec;
  exchange: SurfaceExchange;
  render: () => UIResource;
}) {
  let unregister;
  let resource;
  try {
    resource = render();
    // Publish only public coordinates and fixed decisions. Exchange IDs and rendered content
    // remain inside the host, including when testing approval responses.
    unregister = surfaces.approvalCards?.register({
      runId: ctx.run.id, title: spec.toolId, humanOnly: true, choices: ['confirm', 'cancel'],
    }, ({ decision }, respondedBy) => surfaces.surfaceExchanges.deliver({
      exchangeId: exchange.id, principalId: ctx.principal.id, params: { decision },
    }, { toolId: spec.toolId, respondedBy }).ok);
  } catch (error) {
    // Registration failed before askOnce took ownership of closing the exchange.
    exchange.close({});
    throw error;
  }
  try {
    return await askOnce({ exchange, emission: { channel: 'mcp-ui', payload: { resource } } });
  } finally {
    unregister?.();
  }
}

/** Re-read the active person before disclosure and before resuming the domain writer.
 * Domain writers retain their own current permission and revision checks. */
export async function requireAccessApprover({ surfaces, principalId, toolId, access }: {
  surfaces: ChatDeleteSurfaceDeps; principalId: string; toolId: string; access: AccessApprovalDescription | undefined;
}, _optional = {}): Promise<void> {
  if (!access) return;
  if (access.resources.some(resource => resource.scope.personId !== principalId)) throw new ToolInputError({ message: `${toolId}: this access proposal belongs to another person. Nothing was changed. Request access for your own signed-in session.` });
  if (!surfaces.assertAccessApprover) throw new ToolInputError({ message: `${toolId}: this chat cannot verify the person approving access. Nothing was changed. Reopen the chat in your signed-in admin session.` });
  await surfaces.assertAccessApprover({ toolId, principalId });
}

function recordConfirmationPolicy({ ctx, toolId, scheduled }: {
  ctx: ToolExecutionContext; toolId: string; scheduled: boolean;
}): void {
  recordRunApprovalEvidence(ctx.run, {
    id: `policy:${ctx.executionId}`,
    evidence: { toolId, executionId: ctx.executionId, phase: 'policy', outcome: scheduled ? 'scheduled' : 'required' },
  });
}

function confirmationReceiptEvidence({ receipt, toolId, executionId }: {
  receipt: ApprovalReceipt; toolId: string; executionId: string;
}): RunApprovalEvidence {
  const coordinates = { toolId, executionId };
  switch (receipt.kind) {
    case 'open': return { ...coordinates, phase: 'card', outcome: 'emitted' };
    case 'ended': return { ...coordinates, phase: 'decision', outcome: receipt.reason };
    case 'answered': return { ...coordinates, phase: 'decision', outcome: receipt.confirmed ? 'approved' : 'declined',
      ...(receipt.respondedBy === undefined ? {} : { respondedBy: receipt.respondedBy }),
    };
  }
}

function openConfirmation({ ctx, surfaces, spec, emitSurface }: { ctx: ToolExecutionContext; surfaces: HumanConfirmSurfaceDeps; spec: HumanConfirmSpec; emitSurface: SurfaceEmitter }) {
  // Shorthand `{ toolId }` on purpose: the allowlist completeness scan resolves the `toolId` of
  // each `requireHumanConfirm` CALL instead, and skips this parameterised open.
  const { toolId } = spec;
  // Observe-only and synchronous inside the exchange; the answer below still comes only from the card.
  const receipts = surfaces.approvalReceiptsFor?.({ ctx });
  const binding = { toolId, principalId: ctx.principal.id };
  // A late click must never reissue a cancelled write. Live cards can still reconnect.
  const emit = withoutRestore(emitSurface);
  return surfaces.surfaceExchanges.open({ binding, emit }, {
    singleAnswer: true,
    onApprovalReceipt(input, options) {
      const { receipt } = input;
      const id = `exchange:${receipt.exchangeId}`;
      recordRunApprovalTiming(ctx.run, { id, pending: receipt.kind === 'open' });
      recordRunApprovalEvidence(ctx.run, {
        id,
        evidence: confirmationReceiptEvidence({ receipt, toolId, executionId: ctx.executionId }),
      });
      // The exchange catches rejected observer promises without delaying the answer.
      return receipts?.onApprovalReceipt(input, options);
    },
  });
}

/**
 * The model-facing result for an answer that was not a confirm — one wording for every gated tool,
 * so the model learns one shape: `cancelled: true` means the human said no; otherwise `reason` says
 * why no answer came. Spread it next to the tool's own `<verb>ed: false` flag.
 *
 * @complexity O(1).
 */
export function notConfirmedResult(outcome: Extract<ConfirmationOutcome, { confirmed: false }>): {
  cancelled: boolean;
  reason?: "expired" | "abandoned";
  note: string;
} {
  if (outcome.reason === "declined") return declinedConfirmationResult();
  return {
    cancelled: false,
    reason: outcome.reason,
    note:
      outcome.reason === "expired"
        ? "The user did not answer the confirmation dialog before it expired. Nothing was changed. Do not retry this action or reopen its confirmation automatically. Tell the user it expired and nothing changed, then wait for a new explicit request."
        : "The confirmation dialog was closed because the run ended. Nothing was changed.",
  };
}

/** Bind domain descriptions to the one Jini approval lifecycle and authenticated browser transport.
 * The host keeps wording and result flags; Jini freezes inputs, binds the actor and handles aborts.
 * Existing gated-mutation handlers use the compatibility adapter above so their gateway ceremonies
 * and actor-rule registration proof stay intact.
 * @returns A branded handler; missing transport and storage failures remain fail-closed.
 * @example approvalToolHandler({ surfaces, prepare, describe, run }, { flag: 'removed' });
 */
export function approvalToolHandler<TPrepared>(
  { surfaces, prepare, describe, run, confirm, combineDescriptions }: {
    surfaces: HumanConfirmSurfaceDeps;
    confirm: (required: { ctx: ToolExecutionContext; surfaces: HumanConfirmSurfaceDeps; spec: HumanConfirmSpec }, optional: ToolExecutionOptions) => Promise<HumanConfirmOutcome>;
    combineDescriptions: (required: { descriptions: readonly HumanConfirmSpec[] }) => HumanConfirmSpec;
    prepare: (required: { ctx: ToolExecutionContext }, optional: ToolExecutionOptions) => Promise<TPrepared>;
    describe: (required: { ctx: ToolExecutionContext; prepared: TPrepared }) => HumanConfirmSpec | Promise<HumanConfirmSpec>;
    run: (required: { ctx: ToolExecutionContext; prepared: TPrepared; confirmer: HumanConfirmer; choice?: string }, optional: ToolExecutionOptions) => Promise<unknown>;
  },
  { flag = 'executed', ask = () => true, rememberKey, remembered, declined, batch = false }: {
    flag?: string;
    ask?: (required: { prepared: TPrepared }) => boolean;
    rememberKey?: (required: { prepared: TPrepared }) => string | undefined;
    remembered?: RememberedApprovalPort;
    declined?: (required: { reason: 'declined' | 'expired' | 'abandoned'; prepared?: TPrepared }) => unknown;
    batch?: boolean;
  } = {},
): ToolHandler {
  const steps: ApprovalSteps<TPrepared, HumanConfirmSpec> = {
    prepare,
    describe: async ({ ctx, prepared }) => {
      const description = await describe({ ctx, prepared });
      return description.access
        ? { kind: 'access', ask: true, description, access: description.access }
        : withRememberKey({ base: { ask: ask({ prepared }), description }, rememberKey: rememberKey?.({ prepared }) });
    },
    askHuman: ({ ctx, description }, options) => confirm({ ctx, surfaces, spec: description }, options),
    run,
    notConfirmed: declined ?? (({ reason }) => ({ [flag]: false, ...notConfirmedResult({ confirmed: false, reason }) })),
  };
  if (batch) return createBatchApprovalHandler({ steps, combineDescriptions });
  return createApprovalHandler(steps, remembered === undefined ? {} : { remembered });
}

/** Adds `rememberKey` only when the caller produced one (exactOptionalPropertyTypes: an absent key, never `undefined`).
 *  @complexity O(1). */
function withRememberKey<T extends object>({ base, rememberKey }: { base: T; rememberKey: string | undefined }, _optional = {}): T & { rememberKey?: string } {
  return rememberKey === undefined ? base : { ...base, rememberKey };
}
