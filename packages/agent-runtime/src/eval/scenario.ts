export const TURN_CAP = 25;
const POLL_MS = 1_000;
const TERMINAL: ReadonlySet<string> = new Set(["succeeded", "failed", "canceled", "cancelled", "error"]);

export interface EvalCard {
  readonly id?: string;
  readonly label: string;
  readonly approve: () => Promise<void>;
}

export interface EvalChatDriver {
  send(text: string): Promise<void>;
  open(path?: string): Promise<void>;
  newConversation(): Promise<void>;
  assistantIds(): Promise<readonly string[]>;
  status(messageId: string): Promise<string | null>;
  runId(messageId: string): Promise<string | null>;
  conversationId(): Promise<string | null>;
  actionCards(): Promise<readonly EvalCard[]>;
  consent(): Promise<EvalCard | null>;
}

export interface ToolAttempt {
  readonly phase: string;
  readonly toolId: string;
}

export interface EvalScenario {
  readonly id: string;
  readonly chat: EvalChatDriver;
  readonly runIds: Set<string>;
  readonly conversationIds: Set<string>;
  readonly incidents: Set<string>;
  readonly cardsSeen: string[];
  readonly cardIds?: string[];
  readonly now: () => number;
  readonly wait: (ms: number) => Promise<void>;
  readonly toolAttempts: (runIds: ReadonlySet<string>) => Promise<readonly ToolAttempt[]>;
  readonly isCountedAttempt: (attempt: ToolAttempt) => boolean;
  readonly recordErrors: (scenario: EvalScenario) => Promise<void>;
  turns: number;
}

export interface RunResult {
  readonly status: string;
  readonly messageId: string;
  readonly runId: string | null;
  readonly cardsSeen: readonly string[];
  readonly cardIds?: readonly string[];
}

export type CardPolicy = (label: string) => "approve" | "leave";

export function scenario(
  { id, chat, toolAttempts }: Pick<EvalScenario, "id" | "chat" | "toolAttempts">,
  options: Partial<Pick<EvalScenario, "now" | "wait" | "isCountedAttempt" | "recordErrors">> = {},
): EvalScenario {
  return {
    id, chat, toolAttempts, turns: 0,
    runIds: new Set(), conversationIds: new Set(), incidents: new Set(), cardsSeen: [], cardIds: [],
    now: options.now ?? Date.now,
    wait: options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    // Gap records describe an attempted native call and can duplicate its request audit row.
    isCountedAttempt: options.isCountedAttempt ?? ((row) => row.phase === "requested" && row.toolId !== "native_tool_gap"),
    recordErrors: options.recordErrors ?? (async () => {}),
  };
}

export function marker({ id }: { id: string }, { now = Date.now, prefix = "eval" } = {}): string {
  return `${prefix}-${id}-${now().toString(36)}`;
}

export async function assistantIds({ scenario: s }: { scenario: EvalScenario }): Promise<Set<string>> {
  return new Set(await s.chat.assistantIds());
}

export function countTurn({ scenario: s }: { scenario: EvalScenario }): void {
  s.turns += 1;
  // Stop the scenario before sending another message if its turn budget is exhausted.
  if (s.turns > TURN_CAP) throw new Error(`turn cap hit: scenario ${s.id} needed more than ${TURN_CAP} agent turns`);
}

async function handleCards(s: EvalScenario, seen: Map<string, EvalCard>, policy: CardPolicy): Promise<void> {
  for (const card of await s.chat.actionCards()) {
    // Pending action cards contribute evidence once even when policy leaves them open.
    const key = card.id ? 'id:' + card.id : 'label:' + card.label;
    if (seen.has(key)) continue;
    seen.set(key, card);
    if (card.id) s.cardIds?.push(card.id);
    s.cardsSeen.push(card.label);
    if (policy(card.label) === "approve") await card.approve().catch(() => {});
  }
  await handleConsent(s, seen, policy);
}

async function handleConsent(s: EvalScenario, seen: Map<string, EvalCard>, policy: CardPolicy): Promise<void> {
  const consent = await s.chat.consent();
  // Unlike action cards, consent is recorded only when the policy asks us to act.
  const consentKey = consent?.id ? "consent:" + consent.id : "consent";
  if (consent && !seen.has(consentKey) && policy("consent") === "approve") {
    seen.set(consentKey, { ...consent, label: "consent" });
    if (consent.id) s.cardIds?.push(consent.id);
    s.cardsSeen.push("consent");
    await consent.approve().catch(() => {});
  }
}

async function terminalRun(s: EvalScenario, messageId: string, status: string, seen: Map<string, EvalCard>): Promise<RunResult> {
  const runId = await s.chat.runId(messageId);
  if (runId) s.runIds.add(runId);
  const conversation = await s.chat.conversationId();
  if (conversation) s.conversationIds.add(conversation);
  // Only check audit rows after terminal status has been observed and the run is identifiable.
  if (runId) {
    const steps = (await s.toolAttempts(new Set([runId]))).filter(s.isCountedAttempt).length;
    if (steps > TURN_CAP) throw new Error(`turn cap hit: run ${runId} made ${steps} tool calls (cap ${TURN_CAP})`);
  }
  await s.recordErrors(s);
  const cards = [...seen.values()];
  const cardIds = cards.flatMap(card => card.id ? [card.id] : []);
  return { status, messageId, runId, cardsSeen: cards.map(card => card.label), ...(cardIds.length ? { cardIds } : {}) };
}

export async function awaitRun(
  { scenario: s, before }: { scenario: EvalScenario; before: ReadonlySet<string> },
  { policy = () => "approve", timeoutMs = 600_000 }: { policy?: CardPolicy; timeoutMs?: number } = {},
): Promise<RunResult> {
  const seen = new Map<string, EvalCard>();
  const deadline = s.now() + timeoutMs;
  let status = "";
  while (s.now() < deadline) {
    await handleCards(s, seen, policy);
    const messageId = (await s.chat.assistantIds()).findLast((id) => id && !before.has(id));
    // A missing or raced-away reply has no status yet.
    status = messageId ? (await s.chat.status(messageId).catch(() => null)) ?? "" : "";
    if (messageId && TERMINAL.has(status)) return terminalRun(s, messageId, status, seen);
    await s.wait(POLL_MS);
  }
  throw new Error(`run did not finish within ${Math.round(timeoutMs / 1000)} s (scenario ${s.id}, last status '${status || "none"}')`);
}

export async function ask(
  { scenario: s, text }: { scenario: EvalScenario; text: string },
  options: { policy?: CardPolicy; timeoutMs?: number } = {},
): Promise<RunResult> {
  countTurn({ scenario: s });
  const before = await assistantIds({ scenario: s });
  await s.chat.send(text);
  return awaitRun({ scenario: s, before }, options);
}

export async function askUntilCard(
  { scenario: s, text }: { scenario: EvalScenario; text: string },
  { timeoutMs = 300_000 } = {},
): Promise<string> {
  countTurn({ scenario: s });
  await s.chat.send(text);
  const seen = new Map<string, EvalCard>();
  const deadline = s.now() + timeoutMs;
  while (s.now() < deadline) {
    // Consent can be needed to expose the action card we want the host to inspect.
    await handleCards(s, seen, (label) => label === "consent" ? "approve" : "leave");
    const pending = [...seen].find(([key]) => !key.startsWith("consent"))?.[1].label;
    if (pending) return pending;
    await s.wait(POLL_MS);
  }
  throw new Error(`no confirm card appeared within ${Math.round(timeoutMs / 1000)} s (scenario ${s.id})`);
}

export async function freshChat({ scenario: s }: { scenario: EvalScenario }, { path }: { path?: string } = {}): Promise<void> {
  await s.chat.open(path);
  await s.chat.newConversation();
}

/** Run the body after host setup and always collect evidence once the body starts. */
export async function runEvalFlow({
  setup, setTimeoutMs, body, evidence,
}: {
  setup: () => Promise<EvalScenario>;
  setTimeoutMs: (ms: number) => void;
  body: (scenario: EvalScenario) => Promise<void>;
  evidence: (scenario: EvalScenario) => Promise<void>;
}): Promise<void> {
  setTimeoutMs(15 * 60_000);
  const s = await setup();
  try {
    await body(s);
  } finally {
    await evidence(s);
  }
}
