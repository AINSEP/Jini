/** One-use, host-owned confirmation handoff. No route, authentication or run I/O lives here. */
import { EventType, type Interrupt } from '@ag-ui/core';
import { RunAgentInputSchema } from '@ag-ui/core/schemas';
import { MCP_UI_ACTION_PLAN_META_KEY, MCP_UI_EXPIRES_AT_META_KEY } from '@jini-ai/protocol/mcp-ui';
import { SURFACE_EXCHANGE_META } from '../surface-recovery.js';
import type { AgUiEvent } from './event-projection.js';

type Empty = Record<string, never>;
type ResumeDecision = 'allow' | 'deny' | 'cancelled';
type ResumeEntry = NonNullable<ReturnType<typeof RunAgentInputSchema.parse>['resume']>[number];

export function confirmationInterrupt(
  { threadId, runId, interrupt }: { threadId: string; runId: string; interrupt: Interrupt },
  _optional: Empty = {},
): Extract<AgUiEvent, { type: EventType.RUN_FINISHED }> {
  return { type: EventType.RUN_FINISHED, threadId, runId,
    outcome: { type: 'interrupt', interrupts: [{ ...interrupt, reason: 'confirmation' }] } };
}

function readResume(input: unknown): { threadId: string; parentRunId?: string | undefined; runId: string; answer: ResumeEntry } | undefined {
  const parsed = RunAgentInputSchema.safeParse(input);
  if (!parsed.success || parsed.data.resume?.length !== 1) return undefined;
  const { threadId, parentRunId, runId, resume } = parsed.data;
  return { threadId, parentRunId: parentRunId ?? undefined, runId, answer: resume[0]! };
}

function decisionFor(answer: ResumeEntry): ResumeDecision | undefined {
  if (answer.status === 'cancelled') return 'cancelled';
  if (answer.payload === 'allow') return 'allow';
  if (answer.payload === 'deny' || answer.payload === 'dismissed') return 'deny';
  return undefined;
}

/** Legacy readers treat dismissed and cancelled answers as denials. */
export function readConfirmationResume(
  { input, threadId, runId, interruptId }: { input: unknown; threadId: string; runId: string; interruptId: string },
  _optional: Empty = {},
): { decision: 'allow' | 'deny' } | undefined {
  const resume = readResume(input);
  if (!resume || resume.threadId !== threadId || resume.parentRunId !== runId || resume.answer.interruptId !== interruptId) return undefined;
  const decision = decisionFor(resume.answer);
  return decision ? { decision: decision === 'cancelled' ? 'deny' : decision } : undefined;
}

type Caps = { global: number; perScope: number };
type PauseAddress = { ownerKey: string; threadId: string; parentRunId: string };
export interface AgUiResumeRecord<State> extends PauseAddress {
  scopeKey: string;
  interruptId: string;
  expiresAtMs: number;
  state: State;
}
interface PauseSlot<Entry> {
  entry: Entry;
  cancelTimer?: () => void;
}

function createPauseTable<Entry extends Pick<AgUiResumeRecord<unknown>, 'scopeKey' | 'interruptId' | 'expiresAtMs'>>(
  { caps, nowMs, onExpire }: { caps: Caps; nowMs: () => number; onExpire: (entry: Entry) => void },
) {
  const records = new Map<string, PauseSlot<Entry>>();
  function take(slot: PauseSlot<Entry>): Entry | undefined {
    if (records.get(slot.entry.interruptId) !== slot) return undefined;
    records.delete(slot.entry.interruptId);
    slot.cancelTimer?.();
    return slot.entry;
  }
  function expire(slot: PauseSlot<Entry>): void {
    if (slot.entry.expiresAtMs <= nowMs() && take(slot)) onExpire(slot.entry);
  }
  return {
    park(entry: Entry): PauseSlot<Entry> | undefined {
      let scoped = 0;
      for (const slot of [...records.values()]) expire(slot);
      for (const slot of records.values()) if (slot.entry.scopeKey === entry.scopeKey) scoped++;
      if (entry.expiresAtMs <= nowMs() || records.has(entry.interruptId)) return undefined;
      if (records.size >= caps.global || scoped >= caps.perScope) return undefined;
      const slot = { entry: { ...entry } };
      records.set(entry.interruptId, slot);
      return slot;
    },
    get(id: string): PauseSlot<Entry> | undefined { return records.get(id); },
    live(id: string): PauseSlot<Entry> | undefined {
      const slot = records.get(id);
      if (slot) expire(slot);
      return records.get(id);
    },
    all(): PauseSlot<Entry>[] { return [...records.values()]; },
    take,
    expire,
  };
}

type AbandonReason = 'expired' | 'stopped' | 'shutdown';
type Abandoned<State> = { entry: AgUiResumeRecord<State>; reason: AbandonReason };
export interface AgUiResumeRegistry<State> {
  park(required: AgUiResumeRecord<State>, optional?: Empty): boolean;
  claim(required: { input: unknown; ownerKey: string }, optional?: Empty):
    { entry: AgUiResumeRecord<State>; runId: string; decision: ResumeDecision } | undefined;
  abandon(required: { interruptId: string; reason: AbandonReason }, optional?: Empty): boolean;
  abandonWhere(required: { matches: (entry: AgUiResumeRecord<State>) => boolean; reason: AbandonReason }, optional?: Empty): number;
  shutdown(required: Empty, optional?: Empty): void;
}

function wireId(value: string, max: number): boolean {
  return value.trim().length > 0 && value.length <= max;
}

function sameAddress(entry: PauseAddress, claimant: PauseAddress): boolean {
  return entry.ownerKey === claimant.ownerKey && entry.threadId === claimant.threadId && entry.parentRunId === claimant.parentRunId;
}

function claimAddress(input: unknown, ownerKey: string, maxWireIdChars: number):
  (PauseAddress & { runId: string; interruptId: string; decision: ResumeDecision }) | undefined {
  const resume = readResume(input);
  if (!resume?.parentRunId || !ownerKey || resume.runId === resume.parentRunId) return undefined;
  const { threadId, parentRunId, runId, answer } = resume;
  if (!wireId(runId, maxWireIdChars) || !wireId(answer.interruptId, maxWireIdChars)) return undefined;
  const decision = decisionFor(answer);
  return decision ? { ownerKey, threadId, parentRunId, runId, interruptId: answer.interruptId, decision } : undefined;
}

function claimResume<State>(
  { input, ownerKey, maxWireIdChars, table }: {
    input: unknown; ownerKey: string; maxWireIdChars: number;
    table: ReturnType<typeof createPauseTable<AgUiResumeRecord<State>>>;
  },
): ReturnType<AgUiResumeRegistry<State>['claim']> {
  const address = claimAddress(input, ownerKey, maxWireIdChars);
  if (!address) return undefined;
  const slot = table.live(address.interruptId);
  if (!slot || !sameAddress(slot.entry, address)) return undefined;
  const entry = table.take(slot);
  return entry ? { entry, runId: address.runId, decision: address.decision } : undefined;
}

/** Park typed host state until its verified owner claims it, or one abandonment path takes it. */
export function createAgUiResumeRegistry<State>(
  { caps, nowMs, schedule, onAbandon }: {
    caps: Caps; nowMs: () => number;
    schedule: (required: { delayMs: number; callback: () => void }, optional: Empty) => () => void;
    onAbandon: (required: Abandoned<State>, optional: Empty) => void;
  },
  { maxWireIdChars = 128 }: { maxWireIdChars?: number } = {},
): AgUiResumeRegistry<State> {
  const table = createPauseTable<AgUiResumeRecord<State>>({ caps, nowMs, onExpire: entry => onAbandon({ entry, reason: 'expired' }, {}) });
  let closed = false;
  const abandon = (slot: PauseSlot<AgUiResumeRecord<State>> | undefined, reason: AbandonReason): boolean => {
    const entry = slot && table.take(slot);
    if (!entry) return false;
    onAbandon({ entry, reason }, {});
    return true;
  };
  const registry: AgUiResumeRegistry<State> = {
    park(entry, _optional = {}): boolean {
      if (closed || !entry.ownerKey || !Number.isFinite(entry.expiresAtMs) || !wireId(entry.interruptId, maxWireIdChars)) return false;
      const slot = table.park(entry);
      if (!slot) return false;
      const cancelTimer = schedule({ delayMs: Math.max(0, entry.expiresAtMs - nowMs()), callback: () => table.expire(slot) }, {});
      if (table.get(entry.interruptId) === slot) slot.cancelTimer = cancelTimer;
      else cancelTimer();
      return true;
    },
    claim({ input, ownerKey }, _optional = {}): ReturnType<AgUiResumeRegistry<State>['claim']> {
      return claimResume({ input, ownerKey, maxWireIdChars, table });
    },
    abandon({ interruptId, reason }, _optional = {}): boolean { return abandon(table.get(interruptId), reason); },
    abandonWhere({ matches, reason }, _optional = {}): number {
      let count = 0;
      for (const slot of table.all()) if (matches(slot.entry) && abandon(slot, reason)) count++;
      return count;
    },
    shutdown(_required, _optional = {}): void {
      closed = true;
      registry.abandonWhere({ reason: 'shutdown', matches: () => true });
    },
  };
  return registry;
}

type LegacyAddress = { owner: string; threadId: string; runId: string; interruptId: string };
type LegacyEntry = LegacyAddress & { state: unknown; scopeKey: string; abandonAtMs: number };
interface LegacyStore {
  park(entry: LegacyEntry, optional?: Empty): boolean;
  claim(address: LegacyAddress, optional?: Empty): LegacyEntry | undefined;
  remove(required: { interruptId: string }, optional?: Empty): boolean;
}

/** Preserve the original untimed store interface over the same one-use pause table. */
export function createAgUiPauseStore(
  { caps, nowMs }: { caps: Caps; nowMs: () => number }, _optional: Empty = {},
): LegacyStore {
  const table = createPauseTable<{ expiresAtMs: number; scopeKey: string; interruptId: string; legacy: LegacyEntry }>({
    caps, nowMs, onExpire: () => {},
  });
  return {
    park(entry, _optional = {}): boolean {
      return !!table.park({ expiresAtMs: entry.abandonAtMs, scopeKey: entry.scopeKey, interruptId: entry.interruptId, legacy: { ...entry } });
    },
    claim({ owner, threadId, runId, interruptId }, _optional = {}): LegacyEntry | undefined {
      const slot = table.live(interruptId);
      const entry = slot?.entry.legacy;
      if (!slot || !entry || entry.owner !== owner || entry.threadId !== threadId || entry.runId !== runId) return undefined;
      return table.take(slot)?.legacy;
    },
    remove({ interruptId }, _optional = {}): boolean {
      const slot = table.get(interruptId);
      return !!slot && !!table.take(slot);
    },
  };
}

type CardMeta = Record<string, unknown>;
function record(value: unknown): CardMeta | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as CardMeta : undefined;
}
function cardText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512;
}
function hasConfirmationPair(actions: unknown): boolean {
  if (!Array.isArray(actions)) return false;
  const ids = actions.map((action: unknown) => record(action)?.id);
  return ids.includes('confirm') && ids.includes('cancel');
}

export interface AgUiApprovalCard {
  exchangeId: string;
  toolId: string;
  message: string;
  expiresAtMs?: number;
}

function cardMeta(value: unknown): CardMeta | undefined {
  return record(record(record(value)?.resource)?._meta);
}

function approvalFromMeta(meta: CardMeta, fallbackMessage: string): AgUiApprovalCard | undefined {
  const exchange = record(meta[SURFACE_EXCHANGE_META]);
  const plan = record(meta[MCP_UI_ACTION_PLAN_META_KEY]);
  if (!exchange || !plan || !hasConfirmationPair(plan.actions)) return undefined;
  const { exchangeId, toolId } = exchange;
  if (!cardText(exchangeId) || !cardText(toolId)) return undefined;
  const card = { exchangeId, toolId, message: cardText(plan.title) ? plan.title : fallbackMessage };
  const expiresAtMs = meta[MCP_UI_EXPIRES_AT_META_KEY];
  return typeof expiresAtMs === 'number' && Number.isFinite(expiresAtMs) ? { ...card, expiresAtMs } : card;
}

/** Identify only MCP-UI exchange cards with both confirmation actions. Other cards stay ordinary. */
export function readAgUiApprovalCard(
  { event, extensionPrefix, fallbackMessage }: { event: AgUiEvent; extensionPrefix: string; fallbackMessage: string },
  _optional: Empty = {},
): AgUiApprovalCard | undefined {
  if (event.type !== EventType.CUSTOM || event.name !== `${extensionPrefix}mcp-ui`) return undefined;
  const meta = cardMeta(event.value);
  return meta ? approvalFromMeta(meta, fallbackMessage) : undefined;
}
