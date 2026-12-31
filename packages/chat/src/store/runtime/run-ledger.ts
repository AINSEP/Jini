import { assessClaimedSurface, CLAIMED_SURFACE_INCOMPLETE } from '../../core/claimed-surface.js';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { resetRecoveryProgress } from "./durable-run-queries.js";

import { dedupeToolUsesById } from "../../core/tool-events.js";
import { isTerminalRunStatus, type ChatRunStatus } from "../../core/messages.js";
import { sql } from '../sql/kysely.js';
import type { ExpressionBuilder } from 'kysely';
import { messageReadVersion } from "../sql/read-version.js";
import { spliceEventsJson } from "./events-json.js";
import { redactReplyForStorage, type AssistantReplyRedactionOptions } from '../assistant-reply-redaction.js';
import { persistedEvents } from "../../core/persisted-events.js";
import { checkpointDelta, checkpointState, codePoints, hasNewToolKey, keepToolCheckpoints, mergedCheckpointEvents } from "./checkpoint-delta.js";
import { savedToolReader, type SavedTools } from "./saved-tool-entries.js";

import type { ChatDatabase, ChatKernel } from "./kernel.js";
import { chatKernelTables } from "../sql/boundary.js";
import { createDurableRunStore, savedRunEvents } from "./durable-run-store.js";
import type { RunIdPolicy } from "../../core/durable-runs/ports.js";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

/**
 * @file The run-status half of chat history: the writes that decide how an assistant turn ENDS.
 *
 * Purpose:
 * The browser formerly competed with the finalizer to finish daemon rows. Daemon acceptance
 * and recovery now own those rows, while request-bound BYOK/AG-UI keep their browser writes.
 * For one attempt the first terminal write wins; subsequent checkpoints or settlements are
 * ignored. Continuation changes the attempt id by CAS while retaining the logical message;
 * an older attempt cannot write afterward. Terminal rows remain absorbing during recovery.
 *
 * How it stays race-free with async storage: every "is it settled?" check and the write it guards
 * run in ONE kernel transaction holding the run's lock ({@link runLockKey}), and {@link
 * ChatRunLedger.settle} takes the same lock. On SQLite that is `BEGIN IMMEDIATE` (the write lock);
 * on Postgres a transaction-scoped advisory lock, since a plain transaction does not serialize there.
 *
 * Architectural role:
 * ONE Kysely body over the chat kernel (`platform/db/chat-kernel.ts`), for every dialect. Nothing
 * here exposes history to request handlers; the cross-owner boot operation
 * ({@link ChatRunLedger.reconcileInterrupted}) supplies a recovery port with the persisted owner
 * and run stub. The recovery coordinator decides whether to reattach, continue or finalize;
 * rows it cannot adopt receive an atomic cancellation fallback rather than spinning forever.
 */

const TERMINAL_STATUSES = ["succeeded", "failed", "canceled"] as const;

export type * from "../../core/durable-runs/ledger-contracts.js";
import type { RunRef, RunProgress, ChatRunLedger, CheckpointOptions, CheckpointState, InterruptedChatTurn } from "../../core/durable-runs/ledger-contracts.js";
import { runLockKey } from "../../core/durable-runs/run-lock.js";
export { runLockKey } from "../../core/durable-runs/run-lock.js";

type MessagesBuilder = ExpressionBuilder<ChatDatabase, "ai_chat_messages">;

/** `run_status` is not terminal (NULL counts as not terminal). */
const notTerminal = (eb: MessagesBuilder) =>
  eb.or([eb("run_status", "is", null), eb("run_status", "not in", TERMINAL_STATUSES)]);

/** The assistant row of exactly this run. */
const isRunRow = (eb: MessagesBuilder, run: RunRef) =>
  eb.and([
    eb("id", "=", run.messageId),
    eb("conversation_id", "=", run.conversationId),
    eb("run_id", "=", run.runId),
    eb("role", "=", "assistant"),
  ]);

/** Retain a longer checkpoint's text and merge non-text replay events under the shared ID rule.
 * @complexity O(b + n) time and space for b serialized bytes across n events. */
function retainSavedEvents(saved: readonly AgentEvent[], incoming: readonly AgentEvent[]): AgentEvent[] {
  const keys = new Set(saved.map((event) => JSON.stringify(event)));
  const additions = incoming.filter((event) => event.kind !== "text" && !keys.has(JSON.stringify(event)));
  return dedupeToolUsesById({ events: [...saved, ...additions] });
}

/** The saved columns a checkpoint compares against: never the events themselves. */
interface SavedProgress { readonly content: string; readonly run_status: string | null; readonly length: unknown }

/**
 * The row a checkpoint writes and whether it is progress.
 *
 * The saved `events_json` is never loaded here: the merge needs only the saved tool barriers the
 * replay lacks, and the progress check only the saved tool keys ({@link savedToolReader}).
 * Blindly appending only new events is NOT equivalent: storage coalesces text deltas (the last
 * text event grows in place) and the merge puts saved-only tool barriers after replay events.
 * The watch-owned delta computes this same merge from its receipt. Native versions, SQL lengths
 * and bounded suffix CAS detect concurrent appends and equal-length replacements; any miss uses
 * this authoritative merge, never a ledger cache or freshness stamp.
 * @complexity O(n) time and space for the n incoming and retained events; one stringify.
 */
function planCheckpoint({ current, progress, savedTools }: { current: SavedProgress; progress: RunProgress; savedTools: SavedTools }, _optional = {}) {
  const events = mergedCheckpointEvents({ saved: savedTools.retained, incoming: progress.events });
  // A checkpoint is the run producing output, so an accepted (`queued`) row is now `running`;
  // nothing else moves it there, and a streaming answer must not read as still waiting.
  const runStatus = current.run_status === "queued" ? "running" : current.run_status;
  return {
    events,
    eventsJson: JSON.stringify(events),
    runStatus,
    grown: progress.content.length > current.content.length || hasNewToolKey({ savedKeys: savedTools.keys, incoming: events }),
    sameColumns: runStatus === current.run_status && progress.content === current.content,
  };
}

/** Whether the stored events equal `eventsJson`, compared in SQL after a free length check. */
async function storedEventsEqual({ ctx, progress, eventsJson, length }: { ctx: Ctx; progress: RunProgress; eventsJson: string; length: unknown }): Promise<boolean> {
  if (length === null || Number(length) !== codePoints(eventsJson)) return false;
  const row = await ctx.kernel.run((db) => db.selectFrom("ai_chat_messages")
    .select(sql<number | boolean>`events_json = ${eventsJson}`.as("same"))
    .where(activeRunPredicate({ run: progress })).executeTakeFirst());
  return Boolean(row?.same);
}

type LedgerKernel = ChatKernel<ChatDatabase>;
type Settlement = Parameters<ChatRunLedger["settle"]>[0];
type ReconcileRequired = NonNullable<Parameters<ChatRunLedger["reconcileInterrupted"]>[0]>;
type ReconcileOptional = NonNullable<Parameters<ChatRunLedger["reconcileInterrupted"]>[1]>;

type LedgerLog = (code: string, detail?: Record<string, never>) => void;

function ledgerLog(): LedgerLog {
  const logger = createConsoleLogger({ prefix: '' });
  return code => logger.error({ message: code });
}

/** The kernel, the clock, the code-only logger and the dialect-specific version expressions every ledger operation shares. */
function ledgerContext({ kernel, now, log, redaction }: { kernel: LedgerKernel; now: () => number; log: LedgerLog; redaction: AssistantReplyRedactionOptions }) {
  const version = messageReadVersion({ kernel });
  const returnedVersion = kernel.dialect === 'sqlite' ? sql<string | null>`null` : version;
  return { kernel, now, log, redaction, version, returnedVersion, savedTools: savedToolReader({ kernel }) };
}
type Ctx = ReturnType<typeof ledgerContext>;

async function isSettled({ kernel, run }: { kernel: LedgerKernel; run: RunRef }): Promise<boolean> {
  const row = await kernel.run((db) =>
    db
      .selectFrom("ai_chat_messages")
      .select("run_status")
      .where("id", "=", run.messageId)
      .where("conversation_id", "=", run.conversationId)
      .where("run_id", "=", run.runId)
      .executeTakeFirst()
  );
  return isTerminalRunStatus({ status: row?.run_status as ChatRunStatus | undefined });
}

/** One guarded delta UPDATE, no saved-column read or parse. A miss is deliberately indistinguishable
 * from an ineligible delta: both must consult the authoritative checkpoint path under this lock. */
async function writeDelta({ ctx, progress, optional }: { ctx: Ctx; progress: RunProgress; optional: CheckpointOptions }, _options = {}): Promise<boolean> {
  const { previous, expected } = optional;
  if (!previous || expected !== previous.length) return false;
  const delta = checkpointDelta({ previous, progress });
  if (!delta) return false;
  const result = await ctx.kernel.run((db) => db.updateTable("ai_chat_messages")
    .set({ content: progress.content, events_json: spliceEventsJson(delta),
      run_status: sql`case when run_status = 'queued' then 'running' else run_status end` })
    .where(activeRunPredicate({ run: progress }))
    .where(sql<boolean>`${ctx.version} = ${previous.version}`)
    .where(sql<boolean>`length(events_json) = ${expected}`)
    // BYOK/AG-UI browser upserts can replace a queued/running projection at the same length.
    // Durable tool appends grow the length; recovery replacements also change run_id.
    .where(sql<boolean>`substr(events_json, length(events_json) - length(cast(${previous.tail} as text)) + 1) = ${previous.tail}`)
    .where(sql<boolean>`length(content) = ${previous.contentLength}`)
    .returning([sql<number>`length(events_json)`.as("length"), sql<number>`length(content)`.as("contentLength"), ctx.returnedVersion.as("version")])
    .executeTakeFirst());
  if (!result) return false;
  if (delta.grown) await resetRecoveryProgress({ kernel: ctx.kernel, messageId: progress.messageId, now: ctx.now });
  await notifyPersisted({ ctx, progress: { ...progress, events: delta.events }, optional, length: Number(result.length), contentLength: Number(result.contentLength), nativeVersion: result.version });
  return true;
}

/** The receipt holds the STORED events (`progress.events` is the merged projection), including
 * saved-only barriers, so the next delta merges from exactly what the row holds. SQLite samples
 * its connection/external-commit generation after ALL writes, while still under the transaction
 * lock. Never capture a later writer's version beside this projection. PG returns the updated
 * row's own MVCC version.
 * @complexity O(1) scalar SQLite read per requested receipt; no payload query or PG extra read.
 */
async function notifyPersisted({ ctx, progress, optional, length, contentLength, nativeVersion }: {
  ctx: Ctx; progress: RunProgress; optional: CheckpointOptions; length: number; contentLength: number;
  nativeVersion: string | null;
}, _options = {}): Promise<void> {
  if (!optional.onPersisted) return;
  // `run` keeps this read on the open transaction, under the write lock.
  const receiptVersion = ctx.kernel.dialect === 'sqlite' ? (await ctx.kernel.run((db) => sql<{ version: string }>`select ${ctx.version} as version`.execute(db))).rows[0]!.version : nativeVersion!;
  optional.onPersisted(checkpointState({ progress, length, contentLength, version: receiptVersion }));
}

/** The saved columns a full checkpoint compares against, with their SQL lengths and native version.
 * Never `events_json`: its length is all the identical-checkpoint check needs up front. */
async function selectCheckpointRow({ ctx, progress }: { ctx: Ctx; progress: RunProgress }) {
  return ctx.kernel.run((db) => db.selectFrom("ai_chat_messages")
    .select(["content", "run_status", sql<number>`length(events_json)`.as("length"), sql<number>`length(content)`.as("contentLength"), ctx.returnedVersion.as("version")])
    .where(activeRunPredicate({ run: progress })).executeTakeFirst());
}

/** Full merge fallback, including identical-checkpoint write elision. The saved prefix is never
 * loaded or parsed; one stringify of the merged events. */
async function writeFullCheckpoint({ ctx, progress, optional }: { ctx: Ctx; progress: RunProgress; optional: CheckpointOptions }, _options = {}): Promise<boolean> {
  const current = await selectCheckpointRow({ ctx, progress });
  if (!current || progress.content.length < current.content.length) return false;
  const savedTools = await ctx.savedTools.read({ messageId: progress.messageId, incoming: progress.events });
  const plan = planCheckpoint({ current, progress, savedTools });
  const stored = { ...progress, events: plan.events };
  // Identical content/events are not progress; accepting without rewriting leaves both the
  // multi-MB column and recovery budget exactly as the guarded UPDATE would have.
  // Under this lock the row was just matched by the update's own predicate, so the update
  // would match (true); returning true without writing preserves that contract.
  if (plan.sameColumns && await storedEventsEqual({ ctx, progress, eventsJson: plan.eventsJson, length: current.length })) {
    await notifyPersisted({ ctx, progress: stored, optional, length: Number(current.length), contentLength: Number(current.contentLength), nativeVersion: current.version });
    return true;
  }
  const result = await ctx.kernel.run((db) => db.updateTable("ai_chat_messages")
    .set({ content: progress.content, events_json: plan.eventsJson, run_status: plan.runStatus })
    .where(activeRunPredicate({ run: progress }))
    .returning([sql<number>`length(events_json)`.as("length"), sql<number>`length(content)`.as("contentLength"), ctx.returnedVersion.as("version")]).executeTakeFirst());
  if (!result) return false;
  if (plan.grown) await resetRecoveryProgress({ kernel: ctx.kernel, messageId: progress.messageId, now: ctx.now });
  await notifyPersisted({ ctx, progress: stored, optional, length: Number(result.length), contentLength: Number(result.contentLength), nativeVersion: result.version });
  return true;
}

async function checkpointRun({ ctx, progress: streamed, optional }: { ctx: Ctx; progress: RunProgress; optional: CheckpointOptions }): Promise<boolean> {
  // Both write paths and the receipt use the persisted projection. It is reference-stable per
  // event, so the next checkpoint's delta still matches this one's receipt.
  const safe = redactReplyForStorage(streamed, ctx.redaction);
  const progress = { ...streamed, content: safe.content, events: persistedEvents(safe.events) };
  let persisted = false;
  let receipt: CheckpointState | undefined;
  // Publish the watch receipt only after COMMIT. A rollback must not advance its CAS base.
  const transactionOptions = optional.onPersisted
    ? { ...optional, onPersisted: (value: typeof receipt) => { persisted = true; receipt = value; } } : optional;
  const written = await ctx.kernel.transaction(async () => {
    await ctx.kernel.lockKey(runLockKey(progress));
    if (await writeDelta({ ctx, progress, optional: transactionOptions })) return true;
    return writeFullCheckpoint({ ctx, progress, optional: transactionOptions });
  });
  if (persisted) optional.onPersisted?.(receipt);
  return written;
}

/** One bounded existence read, across owners and engines. Stale active rows conservatively
 * keep the host awake; recovery belongs to the serving boot, never an idle probe.
 * @complexity O(log n) covering-index lookup for n messages; O(1) returned space, no payload reads.
 */
async function anyActiveRun({ kernel }: { kernel: LedgerKernel }): Promise<boolean> {
  const row = await kernel.run(db => db.selectFrom("ai_chat_messages").select("id")
    .where("role", "=", "assistant")
    // Keep the fixed literal predicate identical to the partial index. Parameterized IN
    // cannot establish SQLite's partial-index implication at plan time.
    .where(sql<boolean>`run_status in ('queued', 'running')`)
    .limit(1).executeTakeFirst());
  return row !== undefined;
}

/** The content and events a settlement writes: the longer text wins, saved tool barriers survive. */
function settledProjection(
  { saved, settlement }: { saved: { content: string; events_json: string | null }; settlement: Settlement },
  redaction: AssistantReplyRedactionOptions = {},
): { content: string; events: AgentEvent[] } {
  const keepIncoming = settlementIsAtLeastAsLong({ incoming: settlement.content, saved: saved.content }, redaction);
  const content = keepIncoming ? settlement.content : saved.content;
  const savedEvents = savedRunEvents({ json: saved.events_json });
  // The saved row is already in persisted form; project the settlement too before merging, or the
  // JSON dedupe sees every cut raw line (and every cut tool input) as new and stores it twice.
  const incoming = persistedEvents(settlement.events);
  const events = keepIncoming ? keepToolCheckpoints(savedEvents, incoming) : retainSavedEvents(savedEvents, incoming);
  if (!keepIncoming) {
    if (!events.some((event) => event.kind === "text")) events.unshift({ kind: "text", text: saved.content });
  }
  return { content, events };
}

function settlementIsAtLeastAsLong({ incoming, saved }: { incoming: string; saved: string }, redaction: AssistantReplyRedactionOptions): boolean {
  // A redaction marker can expand the checkpoint. Compare the incoming text in its saved form too.
  // It can also shorten it, so both sides are measured as they would be stored.
  const storedLength = (content: string) => redactReplyForStorage({ content, events: [] }, redaction).content.length;
  return storedLength(incoming) >= storedLength(saved);
}

/** The terminal write of a settlement; false when the guarded update matched no row. */
async function writeTerminal(
  { kernel, settlement, projection }: { kernel: LedgerKernel; settlement: Settlement; projection: { content: string; events: readonly AgentEvent[] } },
): Promise<boolean> {
  const result = await kernel.run((db) =>
    db
      .updateTable("ai_chat_messages")
      .set({
        content: projection.content,
        events_json: JSON.stringify(persistedEvents(projection.events)),
        run_status: settlement.status,
        ended_at: settlement.endedAt,
      })
      .where(activeRunPredicate({ run: settlement }))
      .executeTakeFirst()
  );
  return Number(result.numUpdatedRows) !== 0;
}

async function touchChat({ kernel, conversationId, at }: { kernel: LedgerKernel; conversationId: string; at: number }): Promise<void> {
  await kernel.run((db) =>
    db
      .updateTable("ai_chats")
      .set({ updated_at: at })
      .where("id", "=", conversationId)
      .execute()
  );
}

async function settleRun({ ctx, settlement }: { ctx: Ctx; settlement: Settlement }): Promise<boolean> {
  const { kernel, redaction } = ctx;
  return kernel.transaction(async () => {
    await kernel.lockKey(runLockKey(settlement));
    const saved = await kernel.run((db) => db.selectFrom("ai_chat_messages").select(["content", "events_json"])
      .where(activeRunPredicate({ run: settlement })).executeTakeFirst());
    if (!saved) return false;
    const projection = settledProjection({ saved, settlement }, redaction);
    const terminal = verifyClaimedSurface(settlement, projection);
    if (!await writeTerminal({ kernel, settlement: terminal, projection: redactReplyForStorage(projection, redaction) })) return false;
    await touchChat({ kernel, conversationId: settlement.conversationId, at: settlement.endedAt });
    return true;
  });
}

function verifyClaimedSurface(settlement: Settlement, { content, events }: { content: string; events: AgentEvent[] }): Settlement {
  // A failed or canceled attempt already has an earlier authoritative outcome.
  if (settlement.status !== 'succeeded') return settlement;
  const outcome = assessClaimedSurface({
    runId: settlement.runId, content, events: settlement.events,
    placements: settlement.surfacePlacements, claimed: settlement.claimedSurface,
  });
  if (outcome !== 'incomplete') return settlement;
  events.push({ kind: 'status', code: CLAIMED_SURFACE_INCOMPLETE, label: 'The assistant claimed a surface that was not confirmed on screen.' });
  return { ...settlement, status: 'failed' };
}

async function selectStuckRuns({ kernel }: { kernel: LedgerKernel }) {
  return kernel.run((db) =>
    db
      .selectFrom("ai_chat_messages")
      .innerJoin("ai_chats", "ai_chats.id", "ai_chat_messages.conversation_id")
      .select(["ai_chat_messages.id", "conversation_id", "run_id", "run_status", "content", "events_json", "owner_kind", "owner_id"])
      .where("ai_chat_messages.role", "=", "assistant")
      .where("ai_chat_messages.run_status", "in", ["queued", "running"])
      .orderBy("ai_chat_messages.id")
      .execute()
  );
}
type StuckRow = Awaited<ReturnType<typeof selectStuckRuns>>[number];

/** The persisted owner and run stub the recovery port decides on. */
function interruptedTurn({ row }: { row: StuckRow }, _optional = {}): InterruptedChatTurn {
  return {
    principalId: row.owner_kind === "user" ? row.owner_id : null,
    conversationId: row.conversation_id,
    message: {
      id: row.id, role: "assistant", content: row.content, events: savedRunEvents({ json: row.events_json }),
      ...(row.run_id ? { runId: row.run_id } : {}),
      runStatus: row.run_status as "queued" | "running",
    },
  };
}

/** The row of exactly this stuck run, still not terminal. */
function stuckRowPredicate({ row }: { row: StuckRow }, _optional = {}) {
  return (eb: MessagesBuilder) => eb.and([
    eb("id", "=", row.id), eb("conversation_id", "=", row.conversation_id), eb("role", "=", "assistant"),
    row.run_id === null ? eb("run_id", "is", null) : eb("run_id", "=", row.run_id),
    notTerminal(eb),
  ]);
}

/** A legacy stub without an attempt id, or a host without durable recovery, cannot ever
 * be adopted. Preserve the latest checkpoint under the same lock as settle: discovery's
 * snapshot may be old, and acceptance/recovery may have replaced its run id meanwhile. */
async function cancelStuckRun({ ctx, row, required }: { ctx: Ctx; row: StuckRow; required: ReconcileRequired }): Promise<boolean> {
  const { kernel } = ctx;
  return kernel.transaction(async () => {
    await kernel.lockKey(runLockKey({ conversationId: row.conversation_id, messageId: row.id, runId: row.run_id ?? "" }));
    const matches = stuckRowPredicate({ row });
    const current = await kernel.run((db) => db.selectFrom("ai_chat_messages").select(["content", "events_json"])
      .where(matches).executeTakeFirst());
    if (!current) return false;
    const endedAt = required.now ?? ctx.now();
    const events: AgentEvent[] = [...savedRunEvents({ json: current.events_json }), { kind: "status", label: "Stopped. Saved work is above." }];
    const safe = redactReplyForStorage({ content: current.content, events }, ctx.redaction);
    const result = await kernel.run((db) => db.updateTable("ai_chat_messages")
      .set({ run_status: "canceled", ended_at: endedAt, events_json: JSON.stringify(persistedEvents(safe.events)),
        ...(ctx.redaction.redactAssistantReply ? { content: safe.content } : {}) })
      .where(matches).executeTakeFirst());
    if (Number(result.numUpdatedRows) === 0) return false;
    await touchChat({ kernel, conversationId: row.conversation_id, at: endedAt });
    return true;
  });
}

/**
 * The host may own a class of turns whose lifecycle must not race generic boot repair (a
 * routine run is recorded Interrupted, never re-run). Admission runs outside any write
 * transaction and fails closed: a throwing port leaves the turn alone, and the log carries
 * only a code, never the error text, which could echo prompt or context.
 */
async function admitSafely(
  { ctx, turn, optional }: { ctx: Ctx; turn: InterruptedChatTurn; optional: ReconcileOptional },
): Promise<'recover' | 'leave-owned'> {
  try { return await optional.admit?.({ turn }, {}) ?? 'recover'; }
  catch { ctx.log('CHAT_RUN_RECOVERY_ADMISSION_FAILED'); return 'leave-owned'; }
}

async function reconcileStuckRuns(
  { ctx, required, optional }: { ctx: Ctx; required: ReconcileRequired; optional: ReconcileOptional },
): Promise<number> {
  const stuck = await selectStuckRuns({ kernel: ctx.kernel });
  let count = 0;
  for (const row of stuck) {
    const turn = interruptedTurn({ row });
    if ((await admitSafely({ ctx, turn, optional })) === 'leave-owned') continue;
    const dispatched = await optional.recover?.(turn);
    if (dispatched || await cancelStuckRun({ ctx, row, required })) count += 1;
  }
  return count;
}

/**
 * @param store the chat kernel, or the open `chat.db` handle `createChatStoreFactory` also wraps.
 * @param now Injectable epoch-millisecond clock for progress stamps and the default cancel time.
 * @param log Code-only sink for a failed recovery admission; never receives error text.
 * @complexity indexed guards; checkpoints cost O(delta bytes) plus a SQLite scalar receipt read,
 *   or O(saved + incoming bytes) on fallback. Reconcile costs O(stuck rows + their event bytes).
 */
export function createChatRunLedger<DB extends ChatDatabase>(
  { kernel: hostKernel, isDaemonRunId }: { kernel: ChatKernel<DB>; isDaemonRunId: RunIdPolicy },
  { now = () => Date.now(), log = ledgerLog(), ...redaction }:
  { now?: () => number; log?: LedgerLog } & AssistantReplyRedactionOptions = {},
): ChatRunLedger {
  const kernel = chatKernelTables<DB, ChatDatabase>({ kernel: hostKernel }, {});
  const ctx = ledgerContext({ kernel, now, log, redaction });
  return {
    durable: createDurableRunStore({ kernel, isDaemonRunId }, redaction),
    hasActiveRuns: (_required = {}, _optional = {}) => anyActiveRun({ kernel }),
    unlessSettled({ run, write }, _optional = {}) {
      return kernel.transaction(async () => {
        await kernel.lockKey(runLockKey(run));
        if (await isSettled({ kernel, run })) return { written: false } as const;
        return { written: true, value: await write() } as const;
      });
    },
    settle: (settlement, _optional = {}) => settleRun({ ctx, settlement }),
    checkpoint: (progress, optional = {}) => checkpointRun({ ctx, progress, optional }),
    reconcileInterrupted: (required = {}, optional = {}) => reconcileStuckRuns({ ctx, required, optional }),
  };
}

function activeRunPredicate({ run }: { run: RunRef }) {
  return (eb: ExpressionBuilder<ChatDatabase, "ai_chat_messages">) => eb.and([isRunRow(eb, run), notTerminal(eb)]);
}
