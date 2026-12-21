import { AGENT_SELF_APPROVAL_DISABLED, APPROVAL_SELF_RESPONSE, type ApprovalResponseAudit } from '@jini-ai/core';
import type { DisplayClaim } from './display-claim.js';
import type { ApprovalAnswer, ApprovalSource, Card, PendingApproval, AnswerReceipt } from './contracts.js';

const isolatedClaim = Symbol('isolated test approval');

const selfApprovalRefusal = { accepted: false, ...AGENT_SELF_APPROVAL_DISABLED };
interface ProtectedSource extends ApprovalSource {
  [isolatedClaim]?(input: ApprovalAnswer): Promise<AnswerReceipt>;
}

type Presentation = Omit<PendingApproval, 'id'>;
type Respond = (input: Omit<ApprovalAnswer, 'id'>, respondedBy: ApprovalResponseAudit['respondedBy']) => boolean | Promise<boolean>;
export interface ApprovalRegistrationOptions {
  /** The callback claims this handle under the host's execution lock. The registry owns teardown. */
  displayClaim?: Pick<DisplayClaim<unknown>, 'expiresAt' | 'close'>;
}

export interface ApprovalRegistry extends ApprovalSource {
  register(card: Presentation, respond: Respond, options?: ApprovalRegistrationOptions): () => void;
  /** Trusted renderer entry point for the authenticated owner action. */
  answerHuman(input: ApprovalAnswer): Promise<AnswerReceipt>;
}

function expired(card: PendingApproval) {
  return card.expiresAt !== undefined && !(card.expiresAt > Date.now());
}

function valid(card: PendingApproval, answer: ApprovalAnswer) {
  const picks = answer.picks ?? [];
  return !expired(card) && card.choices.includes(answer.decision) && new Set(picks).size === picks.length &&
    picks.every(id => card.checkboxIds?.includes(id));
}

/** Bind a rendered card's lifetime to its existing answer callback. No token store is enumerated. */
export function createApprovalRegistry(source: string, { auditResponse }: {
  auditResponse?: (response: ApprovalResponseAudit) => void;
} = {}): ApprovalRegistry {
  const cards = new Map<string, { card: PendingApproval; respond: Respond; claimed: boolean; displayClaim?: ApprovalRegistrationOptions['displayClaim'] }>();
  const listeners = new Set<() => void>();
  function changed() { for (const listener of listeners) listener(); }
  function dispose(id: string) {
    const entry = cards.get(id);
    if (!entry) return;
    cards.delete(id);
    entry.displayClaim?.close();
    changed();
  }
  async function deliver(entry: NonNullable<ReturnType<typeof cards.get>>, input: ApprovalAnswer, respondedBy: ApprovalResponseAudit['respondedBy']) {
    entry.claimed = true;
    try {
      const accepted = await entry.respond({ decision: input.decision, ...(input.picks && { picks: input.picks }) }, respondedBy);
      if (accepted) {
        // Retire before calling the audit sink, even if the sink throws.
        dispose(input.id);
        auditResponse?.({ approvalId: input.id, respondedBy, decision: input.decision });
      }
      return { accepted };
    } finally {
      // A registered display claim retires even when the operation rejects or declines the answer.
      if (entry.displayClaim) dispose(input.id);
      entry.claimed = false;
    }
  }
  async function claim(input: ApprovalAnswer, allowProtected: boolean, respondedBy: ApprovalResponseAudit['respondedBy']) {
    const entry = cards.get(input.id);
    if (!entry || entry.claimed || !valid(entry.card, input)) return { accepted: false };
    // Preserve the pending card and its owner reply after a disabled test attempt.
    if (!allowProtected && isProtected(entry.card)) return { ...selfApprovalRefusal };
    return deliver(entry, input, respondedBy);
  }
  const registry: ApprovalRegistry & ProtectedSource = {
    source,
    register(input, respond, { displayClaim } = {}) {
      const id = crypto.randomUUID();
      const card = { ...input, id, ...(displayClaim && { expiresAt: displayClaim.expiresAt }) };
      cards.set(id, { card, respond, claimed: false, displayClaim });
      changed();
      return () => dispose(id);
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async list() {
      for (const [id, { card }] of cards) if (expired(card)) dispose(id);
      return Array.from(cards.values(), entry => structuredClone(entry.card));
    },
    answer: input => claim(input, false, 'agent'),
    answerHuman: input => claim(input, true, 'human'),
    [isolatedClaim]: input => claim(input, true, 'agent'),
  };
  return registry;
}

function isProtected(card: PendingApproval): boolean {
  return card.humanOnly === true || card.agentMayConfirm === false;
}

/** Explicit wire allowlist. Host records can contain credentials or owner/window bindings. */
function project(card: PendingApproval, source: string, id: string): Card {
  return {
    id, source, choices: [...card.choices],
    ...(card.title !== undefined && { title: card.title }),
    ...(card.runId !== undefined && { runId: card.runId }),
    ...(card.conversationId !== undefined && { conversationId: card.conversationId }),
    ...(card.expiresAt !== undefined && { expiresAt: card.expiresAt }),
    ...(card.checkboxIds && { checkboxIds: [...card.checkboxIds] }),
    humanOnly: isProtected(card),
  };
}

export interface MergedApprovals extends ApprovalSource {
  list(): Promise<readonly Card[]>;
}

export function mergeApprovalSources(sources: readonly ApprovalSource[],
  profile: { dev?: boolean; testProfile?: boolean; allowAgentSelfApproval?: boolean } = {}): MergedApprovals {
  const isolated = profile.allowAgentSelfApproval ?? (profile.dev === true && profile.testProfile === true);
  const router = approvalRouter(sources, isolated);
  return { ...router, answer: input => router.answer(input) };
}

function admits(route: Route | undefined, input: ApprovalAnswer): route is Route {
  return !!route && !route.claimed && valid(route.card, input);
}

interface Route { source: ProtectedSource; local: string; card: Card; claimed: boolean }

function dedupe(cards: readonly PendingApproval[]) {
  // Quarantine every occurrence, including the first, and retire any prior route.
  const unique = new Map<string, PendingApproval | null>();
  for (const input of cards) {
    if (!expired(input)) unique.set(input.id, unique.has(input.id) ? null : input);
  }
  return unique;
}

function track(routes: Map<string, Route>, index: number, source: ProtectedSource, input: PendingApproval, live: Set<string>): Route {
  const key = JSON.stringify([index, input.id]);
  live.add(key);
  let route = routes.get(key);
  const label = 'source' in input && typeof input.source === 'string' ? input.source : source.source;
  const card = project(input, label, route?.card.id ?? '');
  if (!route || (!route.claimed && JSON.stringify(card) !== JSON.stringify(route.card))) {
    card.id = crypto.randomUUID();
    route = { source, local: input.id, card, claimed: false };
    routes.set(key, route);
  }
  return route;
}

async function refreshRoutes(inputs: readonly ProtectedSource[], routes: Map<string, Route>) {
  const lists = await Promise.all(inputs.map(source => source.list()));
  const live = new Set<string>();
  const result: Card[] = [];
  lists.forEach((cards, index) => {
    const source = inputs[index]!;
    for (const input of dedupe(cards).values()) {
      if (!input) continue;
      const route = track(routes, index, source, input, live);
      if (!route.claimed) result.push(structuredClone(route.card));
    }
  });
  for (const key of routes.keys()) if (!live.has(key)) routes.delete(key);
  return result;
}

async function deliverRoute(route: Route, input: ApprovalAnswer, allowHuman: boolean): Promise<AnswerReceipt> {
  route.claimed = true;
  const claim = allowHuman && route.source[isolatedClaim];
  const answer = claim || route.source.answer.bind(route.source);
  try {
    const receipt = await answer({
      id: route.local, decision: input.decision, ...(input.picks && { picks: [...input.picks] }),
    });
    route.claimed = receipt.accepted === true;
    return { accepted: route.claimed };
  } catch (error) {
    route.claimed = false;
    throw error;
  }
}

/** Each channel has its own namespace. Re-list before claiming to reject changed or retired cards. */
export function approvalRouter(sources: readonly ApprovalSource[], isolated: boolean, { maskAgentRefusals = false } = {}) {
  const inputs = [...new Set(sources)];
  const routes = new Map<string, Route>();
  let serial = Promise.resolve();
  function list() {
    const next = serial.then(() => refreshRoutes(inputs, routes));
    serial = next.then(() => {}, () => {});
    return next;
  }
  function findRoute(id: string) {
    return [...routes.values()].find(entry => entry.card.id === id);
  }
  function masksRefusal(route: Route | undefined, allowHuman: boolean) {
    return maskAgentRefusals && !allowHuman && (!route || route.card.humanOnly);
  }
  async function answer(input: ApprovalAnswer, allowHuman = isolated): Promise<AnswerReceipt> {
    const maskedRefusal = { accepted: false, ...APPROVAL_SELF_RESPONSE };
    // Only previously issued IDs can name a route, so unknown and protected IDs share this early refusal.
    if (masksRefusal(findRoute(input.id), allowHuman)) {
      // The mounted MCP responder is the proposing agent. Refuse before listing either source.
      return maskedRefusal;
    }
    await list();
    const route = findRoute(input.id);
    // Refresh can retire or replace a route, so mask a stale ID just like an unknown one.
    if (masksRefusal(route, allowHuman)) return maskedRefusal;
    if (!admits(route, input)) return { accepted: false };
    // The router also fences host sources that do not use the local registry.
    if (route.card.humanOnly && !allowHuman) return { ...selfApprovalRefusal };
    return deliverRoute(route, input, allowHuman);
  }
  return {
    source: 'merged', list, answer,
    subscribe(listener: () => void) {
      const disposers = inputs.map(source => source.subscribe?.(listener));
      return () => { for (const dispose of disposers) dispose?.(); };
    },
  };
}
