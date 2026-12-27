/** One-use, host-owned confirmation handoff. No route, authentication or run I/O lives here. */
import { EventType, type Interrupt } from '@ag-ui/core';
import { RunAgentInputSchema } from '@ag-ui/core/schemas';
import { MCP_UI_ACTION_PLAN_META_KEY, MCP_UI_EXPIRES_AT_META_KEY } from '@jini-ai/protocol/mcp-ui';
import { SURFACE_EXCHANGE_META } from '../surface-recovery.js';
import type { AgUiEvent } from './event-projection.js';
import { readApprovalCardAnswer, readApprovalCardRequest, readApprovalChoiceSchema, type ApprovalCardAnswer, type ApprovalCardReopenResult, type ApprovalCardRequest } from './approval-cards.js';
import { prepareApprovalCardReopen, reopenParkedApprovalCard, type ApprovalCardReopenOptions, type ParkedApprovalReopen } from './approval-card-reopen.js';
export type { ApprovalCardReopenOptions } from './approval-card-reopen.js';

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

export { APPROVAL_DELIVERY_UNKNOWN_CODE } from './approval-delivery.js';

type Caps = { global: number; perScope: number };
type PauseAddress = { ownerKey: string; threadId: string; parentRunId: string };
export interface AgUiResumeRecord<State> extends PauseAddress {
  scopeKey: string;
  interruptId: string;
  expiresAtMs: number;
  state: State;
}
interface CardResumeRecord<State> extends AgUiResumeRecord<State> {
  card?: ApprovalCardRequest;
  reopen?: ParkedApprovalReopen;
  isTurnCurrent?: ApprovalCardReopenOptions['isTurnCurrent'];
  boundCall?: { readonly input: unknown };
}
interface PauseSlot<Entry> {
  entry: Entry;
  cancelTimer?: () => void;
}

type PauseLifetime = Pick<AgUiResumeRecord<unknown>, 'scopeKey' | 'interruptId' | 'expiresAtMs'> & {
  reopen?: ParkedApprovalReopen;
};

function removalTime({ entry }: { entry: PauseLifetime }): number {
  return entry.reopen?.retainUntilMs ?? entry.expiresAtMs;
}

function createPauseTable<Entry extends PauseLifetime>(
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
    if (removalTime({ entry: slot.entry }) <= nowMs() && take(slot)) onExpire(slot.entry);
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
interface AgUiResumeRegistry<State> {
  park(required: AgUiResumeRecord<State>, optional?: Empty): boolean;
  claim(required: { input: unknown; ownerKey: string }, optional?: Empty):
    { entry: AgUiResumeRecord<State>; runId: string; decision: ResumeDecision } | undefined;
  abandon(required: { interruptId: string; reason: AbandonReason }, optional?: Empty): boolean;
  abandonWhere(required: { matches: (entry: AgUiResumeRecord<State>) => boolean; reason: AbandonReason }, optional?: Empty): number;
  shutdown(required: Empty, optional?: Empty): void;
}

type CardClaim<State> = { entry: AgUiResumeRecord<State>; runId: string; answer: ApprovalCardAnswer | 'cancelled';
  /** The host uses this snapshot for an opt-in reopenable call's effect. */
  boundCall?: { readonly input: unknown } };
type CardAnswerAudit = {
  /** The actor ID from the authenticated response transport. */
  readonly actorId: string;
  readonly record: (answer: {
    cardId: string; threadId: string; parentRunId: string; actorId: string; answeredAtMs: number;
    decision: ApprovalCardAnswer | { kind: 'custom' };
  }) => void | Promise<void>;
};
interface AgUiCardResumeAccess<State> {
  parkCard(required: Omit<AgUiResumeRecord<State>, 'interruptId'> & { card: ApprovalCardRequest },
    optional?: { reopen?: ApprovalCardReopenOptions }): boolean;
  claimCard(required: { input: unknown; ownerKey: string }, optional?: { audit?: CardAnswerAudit }): CardClaim<State> | undefined;
  /** Called only by the authenticated user transport, never by an agent tool. */
  reopenCard(required: PauseAddress & { cardId: string }, optional?: Empty): Promise<ApprovalCardReopenResult>;
  /** Project scoped pending data into the model's context, without issuing a tool or an answer right. */
  readCardContext(required: PauseAddress, optional?: Empty): { description: string; value: string } | undefined;
}

function wireId(value: string, max: number): boolean {
  return value.trim().length > 0 && value.length <= max;
}

function sameAddress(entry: PauseAddress, claimant: PauseAddress): boolean {
  return entry.ownerKey === claimant.ownerKey && entry.threadId === claimant.threadId && entry.parentRunId === claimant.parentRunId;
}

function claimAddress(input: unknown, ownerKey: string, maxWireIdChars: number):
  (PauseAddress & { runId: string; answer: ResumeEntry }) | undefined {
  const resume = readResume(input);
  if (!resume?.parentRunId || !ownerKey || resume.runId === resume.parentRunId) return undefined;
  const { threadId, parentRunId, runId, answer } = resume;
  if (!wireId(runId, maxWireIdChars) || !wireId(answer.interruptId, maxWireIdChars)) return undefined;
  return { ownerKey, threadId, parentRunId, runId, answer };
}

type PauseTable<State> = ReturnType<typeof createPauseTable<CardResumeRecord<State>>>;
type ClaimRequest<State> = { input: unknown; ownerKey: string; maxWireIdChars: number; table: PauseTable<State> };

function addressedSlot<State>({ input, ownerKey, maxWireIdChars, table }: ClaimRequest<State>):
  { slot: PauseSlot<CardResumeRecord<State>>; runId: string; answer: ResumeEntry } | undefined {
  const address = claimAddress(input, ownerKey, maxWireIdChars);
  if (!address) return undefined;
  const slot = table.live(address.answer.interruptId);
  if (!slot || !sameAddress(slot.entry, address)) return undefined;
  return { slot, runId: address.runId, answer: address.answer };
}

function claimResume<State>(required: ClaimRequest<State>): ReturnType<AgUiResumeRegistry<State>['claim']> {
  const match = addressedSlot(required);
  if (!match || match.slot.entry.card) return undefined;
  const decision = decisionFor(match.answer);
  if (!decision) return undefined;
  const entry = required.table.take(match.slot);
  return entry ? { entry, runId: match.runId, decision } : undefined;
}

function claimCardResume<State>(required: ClaimRequest<State> & { nowMs: () => number; audit: CardAnswerAudit | undefined }): CardClaim<State> | undefined {
  const match = addressedSlot(required);
  if (!match?.slot.entry.card) return undefined;
  const { entry: pending } = match.slot;
  if (pending.isTurnCurrent?.({}) === false) return undefined;
  if (match.answer.status !== 'cancelled' && pending.expiresAtMs <= required.nowMs()) return undefined;
  const answer = match.answer.status === 'cancelled' ? 'cancelled' : readApprovalCardAnswer({
    card: match.slot.entry.card, payload: match.answer.payload,
  });
  if (answer === undefined) return undefined;
  const claim = takeCardClaim({ table: required.table, slot: match.slot, runId: match.runId, answer });
  auditCardAnswer({ audit: required.audit, claim, card: match.slot.entry.card, nowMs: required.nowMs });
  return claim;
}

function auditCardAnswer<State>({ audit, claim, card, nowMs }: {
  audit: CardAnswerAudit | undefined; claim: CardClaim<State> | undefined; card: ApprovalCardRequest; nowMs: () => number;
}): void {
  if (!audit || !claim || claim.answer === 'cancelled') return;
  const { actorId, record } = audit;
  const { interruptId: cardId, threadId, parentRunId } = claim.entry;
  const decision = auditableDecision({ card, answer: claim.answer });
  // Audit is observe-only. Its sink cannot take away an accepted answer.
  try {
    void Promise.resolve(record({ cardId, threadId, parentRunId, actorId, answeredAtMs: nowMs(), decision: structuredClone(decision) })).catch(() => {});
  } catch { /* Keep the accepted answer. */ }
}

function auditableDecision({ card, answer }: { card: ApprovalCardRequest; answer: ApprovalCardAnswer }): ApprovalCardAnswer | { kind: 'custom' } {
  if (card.kind !== 'choice' || answer.kind !== 'choice') return answer;
  const field = readApprovalChoiceSchema({ requestedSchema: card.requestedSchema });
  return field?.options.some(option => option.value === answer.value) ? answer : { kind: 'custom' };
}

function takeCardClaim<State>({ table, slot, runId, answer }: {
  table: PauseTable<State>; slot: PauseSlot<CardResumeRecord<State>>; runId: string; answer: CardClaim<State>['answer'];
}): CardClaim<State> | undefined {
  const entry = table.take(slot);
  if (!entry) return undefined;
  const { boundCall } = entry;
  return { entry: pauseEntry({ entry }), runId, answer, ...(boundCall ? { boundCall } : {}) };
}

function pauseEntry<State>({ entry }: { entry: CardResumeRecord<State> }): AgUiResumeRecord<State> {
  const { boundCall: _input, reopen: _reopen, isTurnCurrent: _current, ...record } = entry;
  return record;
}

type CardResumePorts<State> = {
  table: PauseTable<State>; nowMs: () => number; maxWireIdChars: number; park: (entry: CardResumeRecord<State>) => boolean;
};

async function reopenCard<State>({ ports, address }: {
  ports: CardResumePorts<State>; address: PauseAddress & { cardId: string };
}): Promise<ApprovalCardReopenResult> {
  const { table, nowMs, park, maxWireIdChars } = ports;
  const slot = table.live(address.cardId);
  if (!slot || !sameAddress(slot.entry, address)) return { status: 'unavailable' };
  const { card, reopen, expiresAtMs } = slot.entry;
  if (!card || !reopen || nowMs() < expiresAtMs) return { status: 'unavailable' };
  return reopenParkedApprovalCard({ previous: card, reopen,
    isLive: () => table.live(address.cardId) === slot,
    replace: ({ card: fresh, expiresAtMs: deadline }) => {
      if (!wireId(fresh.id, maxWireIdChars) || table.live(fresh.id)) return false;
      const { reopen: _used, ...entry } = slot.entry;
      return !!table.take(slot) && park({ ...entry, card: fresh, interruptId: fresh.id, expiresAtMs: deadline });
    },
  });
}

function cardResumeAccess<State>(ports: CardResumePorts<State>): AgUiCardResumeAccess<State> {
  const { table, nowMs, maxWireIdChars, park } = ports;
  return {
    parkCard({ card: request, ...entry }, { reopen } = {}): boolean {
      const card = readApprovalCardRequest({ value: request });
      if (!card) return false;
      const reissue = reopen ? reopenBinding({ options: reopen, expiresAtMs: entry.expiresAtMs }) : {};
      return park({ ...entry, ...reissue, interruptId: card.id, card });
    },
    claimCard({ input, ownerKey }, { audit } = {}): CardClaim<State> | undefined {
      return claimCardResume({ input, ownerKey, maxWireIdChars, table, nowMs, audit });
    },
    reopenCard: address => reopenCard({ ports, address }),
    readCardContext(address, _optional = {}): ReturnType<AgUiCardResumeAccess<State>['readCardContext']> {
      const at = nowMs();
      const cards = table.all().flatMap(({ entry }) =>
        entry.card && entry.expiresAtMs > at && sameAddress(entry, address) ? [modelCard({ card: entry.card })] : []);
      if (cards.length === 0) return undefined;
      return { description: 'Pending user decisions. You may recommend a choice, but only the user can submit it.', value: JSON.stringify(cards) };
    },
  };
}

function reopenBinding({ options, expiresAtMs }: { options: ApprovalCardReopenOptions; expiresAtMs: number }) {
  const reopen = prepareApprovalCardReopen({ options, expiresAtMs });
  return { reopen, isTurnCurrent: reopen.options.isTurnCurrent, boundCall: { input: reopen.frozenInput } };
}

function modelCard({ card }: { card: ApprovalCardRequest }) {
  if (card.kind === 'batch') return { ...card, items: card.items.map(({ id, target, title }) => ({ id, target: title ?? target })) };
  // Presentation details belong to the user's card and may contain the full reviewed content.
  const { title, summary: _summary, detail: _detail, facts: _facts, toolId: _toolId, ...choice } = card;
  return { ...choice, target: title ?? choice.target };
}

/** Park typed host state until its verified owner claims it, or one abandonment path takes it. */
export function createAgUiResumeRegistry<State>(
  { caps, nowMs, schedule, onAbandon }: {
    caps: Caps; nowMs: () => number;
    schedule: (required: { delayMs: number; callback: () => void }, optional: Empty) => () => void;
    onAbandon: (required: Abandoned<State>, optional: Empty) => void;
  },
  { maxWireIdChars = 128 }: { maxWireIdChars?: number } = {},
): AgUiResumeRegistry<State> & AgUiCardResumeAccess<State> {
  const table = createPauseTable<CardResumeRecord<State>>({ caps, nowMs,
    onExpire: entry => onAbandon({ entry: pauseEntry({ entry }), reason: 'expired' }, {}) });
  let closed = false;
  const abandon = (slot: PauseSlot<AgUiResumeRecord<State>> | undefined, reason: AbandonReason): boolean => {
    const entry = slot && table.take(slot);
    if (!entry) return false;
    onAbandon({ entry: pauseEntry({ entry }), reason }, {});
    return true;
  };
  function park(entry: CardResumeRecord<State>): boolean {
    if (closed || !entry.ownerKey || !Number.isFinite(entry.expiresAtMs) || !wireId(entry.interruptId, maxWireIdChars)) return false;
    const slot = table.park(entry);
    if (!slot) return false;
    const cancelTimer = schedule({ delayMs: Math.max(0, removalTime({ entry }) - nowMs()), callback: () => table.expire(slot) }, {});
    if (table.get(entry.interruptId) === slot) slot.cancelTimer = cancelTimer;
    else cancelTimer();
    return true;
  }
  const registry: AgUiResumeRegistry<State> = {
    park,
    claim({ input, ownerKey }, _optional = {}): ReturnType<AgUiResumeRegistry<State>['claim']> {
      return claimResume({ input, ownerKey, maxWireIdChars, table });
    },
    abandon({ interruptId, reason }, _optional = {}): boolean { return abandon(table.get(interruptId), reason); },
    abandonWhere({ matches, reason }, _optional = {}): number {
      let count = 0;
      for (const slot of table.all()) if (matches(pauseEntry({ entry: slot.entry })) && abandon(slot, reason)) count++;
      return count;
    },
    shutdown(_required, _optional = {}): void {
      closed = true;
      registry.abandonWhere({ reason: 'shutdown', matches: () => true });
    },
  };
  return Object.assign(registry, cardResumeAccess({ table, nowMs, maxWireIdChars, park }));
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
