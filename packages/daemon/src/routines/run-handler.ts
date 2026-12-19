import type { RoutineActor } from './commands.js';
import type { RoutineRun, RoutineRunCompletion, RoutineRunHandler, RoutineRunHandlerStart } from './types.js';

interface RoutineChatStore {
  create(required: { id: string; title: string; titleSource: 'fallback' }, optional: Record<string, never>): Promise<unknown>;
  appendMessage(required: {
    conversationId: string;
    message: { id: string; content: string; createdAt: number } & (
      { role: 'user' } | { role: 'assistant'; agentId: string; runStatus: 'queued' }
    );
  }, optional: Record<string, never>): Promise<unknown>;
  delete(required: { id: string }, optional: Record<string, never>): Promise<unknown>;
}

export interface RoutineRunStarter<Marker> {
  acceptOwnerChatRun(
    required: { principalId: string; workspaceId: string; conversationId: string; messageId: string; context: Record<string, unknown> },
    optional?: { agentId?: string; routine?: Marker },
  ): Promise<{ runId: string } | null>;
  watchSettlement(
    required: { principalId: string; workspaceId: string; messageId: string },
    optional?: { signal?: AbortSignal },
  ): Promise<{ status: "completed" | "failed" | "canceled"; text: string }>;
}

export interface RoutineRunHandlerRequired<Marker> {
  /** Re-resolves the persisted creator as a CURRENT owner of the mounted workspace, or null. */
  owners: { resolveCurrentOwner(required: { creatorId: string }, optional?: Record<string, never>): Promise<RoutineActor | null> };
  chooseAgent(required: { agentId: string | null; model: string | null }): Choice | Promise<Choice>;
  chatHistory(required: { kind: 'user'; workspaceId: string; userId: string }): RoutineChatStore;
  identify(required: { routineId: string; runId: string; catchUp: boolean; slotAt: number | null }): {
    conversationId: string; userMessageId: string; marker: Marker;
  };
  redact(required: { text: string }): { text: string };
  runStarter: RoutineRunStarter<Marker>;
  updateRun: (required: { id: string; patch: Partial<RoutineRun> }) => void;
  now: () => number;
  newId: () => string;
  /** The consumed slot's time in the owner's locale, for the catch-up explanation. */
  localeTime: (required: { at: number }, optional?: Record<string, never>) => string;
  catchUpText: (required: { localTime: string }, optional?: Record<string, never>) => string;
  /** An accepted run is tracked until it settles or is discarded. */
  approvals?: {
    track(run: { routineRunId: string; agentRunId: string; messageId: string; principalId: string; workspaceId: string }): void;
    untrack(required: { agentRunId: string }): unknown;
  };
}

const SUMMARY_MAX = 280;
/** Collapses whitespace and caps the result at {@link SUMMARY_MAX} characters (ellipsis included). */
export function collapseSummary({ text }: { text: string }, _optional = {}): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= SUMMARY_MAX ? flat : `${flat.slice(0, SUMMARY_MAX - 1).trimEnd()}…`;
}

type Choice = Readonly<{ agentId: string; model: string | null }>;

type Settle = (completion: RoutineRunCompletion) => void;

/** Builds the handler. The returned closures hold all per-run state; nothing is shared between runs. */
export function createRoutineRunHandler<Marker>(required: RoutineRunHandlerRequired<Marker>, _optional: Record<string, never> = {}): RoutineRunHandler {
  return async ({ routine, runId, catchUp = false, slotAt = null }) => {
    const { conversationId, userMessageId, marker } = required.identify({ routineId: routine.id, runId, catchUp, slotAt });
    const assistantMessageId = required.newId();
    let settle!: Settle;
    const completion = new Promise<RoutineRunCompletion>((resolve) => { settle = resolve; });
    const watch = new AbortController();
    const state: { actor?: RoutineActor; choice?: Choice; prompt?: string; created: boolean; accepted: boolean } = { created: false, accepted: false };

    const handle: RoutineRunHandlerStart = {
      projectId: "", conversationId, agentRunId: "", assistantMessageId, completion,
      prepare: async (run) => {
        // `onCreated` fires right after the conversation exists, so a later failed write can still be cleaned up by `discard`.
        const prepared = await prepareRoutineRun({ required, routine, run, ids: { conversationId, userMessageId, assistantMessageId }, catchUp, slotAt,
          onCreated: (actor) => { state.actor = actor; state.created = true; } });
        Object.assign(state, prepared);
      },
      start: async () => {
        const { actor, choice, prompt } = state;
        // A caller must prepare the owned stub before handing it to durable acceptance.
        if (!actor || !choice || prompt === undefined) throw new Error("The routine run was not prepared.");
        const run = await required.runStarter.acceptOwnerChatRun({ principalId: actor.principalId, workspaceId: actor.workspaceId,
          conversationId, messageId: assistantMessageId, context: { prompt, conversationId, assistantMessageId, ...(choice.model ? { model: choice.model } : {}) } },
          { agentId: choice.agentId, routine: marker });
        // A refused acceptance leaves the conversation eligible for discard.
        if (!run) throw new Error("The assistant could not start this routine run.");
        state.accepted = true;
        handle.agentRunId = run.runId;
        // Tracked only after acceptance: approval can be projected for exactly this run and attempt.
        required.approvals?.track({ routineRunId: runId, agentRunId: run.runId, messageId: assistantMessageId, principalId: actor.principalId, workspaceId: actor.workspaceId });
        void completion.then(() => required.approvals?.untrack({ agentRunId: run.runId })).catch(() => { /* Approval cleanup is best effort. */ });
        void watchToCompletion({ required, actor, assistantMessageId, signal: watch.signal, settle });
      },
      discard: () => {
        watch.abort();
        settle({ status: "canceled" });
        // Never remove a durable, accepted conversation.
        if (state.created && !state.accepted && state.actor) void deleteQuietly({ required, actor: state.actor, conversationId });
      },
      discardUnstarted: () => { watch.abort(); settle({ status: "canceled" }); },
    };
    return handle;
  };
}

/** Everything that touches the outside world, run only after the slot claim was won. */
async function prepareRoutineRun<Marker>({ required, routine, run, ids, catchUp, slotAt, onCreated }: {
  required: RoutineRunHandlerRequired<Marker>; routine: Parameters<RoutineRunHandler>[0]["routine"]; run: RoutineRun;
  ids: { conversationId: string; userMessageId: string; assistantMessageId: string }; catchUp: boolean; slotAt: number | null;
  onCreated: (actor: RoutineActor) => void;
}): Promise<{ actor: RoutineActor; choice: Choice; prompt: string }> {
  const creatorId = routine.creatorId;
  const actor = creatorId ? await required.owners.resolveCurrentOwner({ creatorId }, {}) : null;
  if (!actor) throw new Error("This routine's owner no longer manages this workspace, so it did not run.");
  const choice = await required.chooseAgent({ agentId: routine.agentId, model: routine.model ?? null });
  // The actual choice is recorded before launch so a crash after acceptance still shows what ran.
  Object.assign(run, { agentId: choice.agentId, model: choice.model, conversationId: ids.conversationId, assistantMessageId: ids.assistantMessageId });
  required.updateRun({ id: run.id, patch: { agentId: choice.agentId, model: choice.model, conversationId: ids.conversationId, assistantMessageId: ids.assistantMessageId } });
  const redacted = required.redact({ text: routine.prompt }).text;
  const prompt = catchUp && slotAt !== null ? `${required.catchUpText({ localTime: required.localeTime({ at: slotAt }, {}) }, {})}\n\n${redacted}` : redacted;
  const store = required.chatHistory({ kind: "user", workspaceId: actor.workspaceId, userId: actor.principalId });
  await store.create({ id: ids.conversationId, title: routine.name, titleSource: "fallback" }, {});
  onCreated(actor);
  const at = required.now();
  const user = await store.appendMessage({ conversationId: ids.conversationId, message: { id: ids.userMessageId, role: "user", content: prompt, createdAt: at } }, {});
  const stub = await store.appendMessage({ conversationId: ids.conversationId, message: { id: ids.assistantMessageId, role: "assistant", content: "", agentId: choice.agentId, runStatus: "queued", createdAt: at } }, {});
  if (!user || !stub) throw new Error("The routine conversation could not be saved, so the run did not start.");
  return { actor, choice, prompt };
}

/** Settles the run's completion from the owned durable run; never rejects. */
async function watchToCompletion<Marker>({ required, actor, assistantMessageId, signal, settle }: {
  required: RoutineRunHandlerRequired<Marker>; actor: RoutineActor; assistantMessageId: string; signal: AbortSignal; settle: Settle;
}): Promise<void> {
  try {
    const result = await required.runStarter.watchSettlement({ principalId: actor.principalId, workspaceId: actor.workspaceId, messageId: assistantMessageId }, { signal });
    const summary = collapseSummary({ text: result.text });
    if (result.status === "completed") settle({ status: "succeeded", summary });
    else if (result.status === "canceled") settle({ status: "canceled", summary });
    else settle({ status: "failed", summary, error: "The assistant could not finish this routine run." });
  } catch {
    settle({ status: "failed", error: "Could not read the result of this routine run." });
  }
}

async function deleteQuietly<Marker>({ required, actor, conversationId }: { required: RoutineRunHandlerRequired<Marker>; actor: RoutineActor; conversationId: string }): Promise<void> {
  try { await required.chatHistory({ kind: "user", workspaceId: actor.workspaceId, userId: actor.principalId }).delete({ id: conversationId }, {}); } catch { /* best effort: a stray empty chat is harmless */ }
}
