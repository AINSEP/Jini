import { isGuideTopicId } from './topic-schema.js';
import type { GuideTopic } from '@jini-ai/core/contracts/site/agentic-core';
import type { GuideCaller, GuideContribution, GuideFact, GuideResult, GuideTopicView, SiteGuide, SiteGuidePorts } from './types.js';

export class SiteGuideInputError extends Error {
  readonly code = 'invalid_input';
  constructor({ message }: { readonly message: string }, _options: Record<string, never> = {}) { super(message); this.name = 'SiteGuideInputError'; }
}

/** Bound an injected read so an unavailable extension cannot hang learning. Always clear timers.
 * @complexity O(1) beyond the supplied read; rejection text is kept internal to the shell.
 */
async function boundedRead<T>(read: () => Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([Promise.resolve().then(read), new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('site guide read timed out')), timeoutMs);
    })]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}

/** Compose by topic id. Core cards keep their owner; plugins add distinct, permission-gated topics.
 * @complexity O(t) in bounded built-in and contributed topic counts, O(t) lookup space.
 */
function combineTopics({ builtIns, contributions }: { builtIns: readonly GuideTopic[]; contributions: readonly GuideContribution[] }) {
  const topics = new Map(builtIns.map(topic => [topic.id, { topic, source: 'core' }]));
  const byId = new Map<string, { topic: GuideTopic; pluginId: string } | null>();
  for (const contribution of contributions) {
    for (const topic of contribution.topics) {
      // Keep the first position, but never revive an ID after any repeated contribution.
      byId.set(topic.id, byId.has(topic.id) ? null : { topic, pluginId: contribution.pluginId });
    }
  }
  let conflicts = false;
  for (const [id, candidate] of byId) {
    // A contribution cannot replace a host's prose, pointers, workflows or security gates.
    if (topics.has(id) || candidate === null) { conflicts = true; continue; }
    topics.set(id, { topic: candidate.topic, source: candidate.pluginId });
  }
  return { topics: [...topics.values()], conflicts };
}

/** Build a neutral read-only guide over host ports. No product state or plugin loader is ambient.
 * Authorization and contributions are read fresh for each request. Errors from enrichment/facts
 * yield explicit unavailable status without copying arbitrary error messages into model context.
 * @param ports - Facts, authorization, optional enrichment, and host minimal capability cards.
 * @returns One overview/explain service. Invalid input and hidden topics throw SiteGuideInputError.
 * @complexity O(t + p) per request, topics plus distinct permissions; one bulk facts read.
 * @example createSiteGuide({ facts, authorize, builtInTopics: cards }).run({ caller, operation: 'overview' });
 */
export function createSiteGuide(ports: SiteGuidePorts, options: { readonly readTimeoutMs?: number } = {}): SiteGuide {
  const timeoutMs = options.readTimeoutMs ?? 5_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new SiteGuideInputError({ message: 'readTimeoutMs must be a positive finite number' });
  const builtIns = ports.builtInTopics ?? MINIMAL_TOPICS;
  if (builtIns.length > 256 || new Set(builtIns.map(topic => topic.id)).size !== builtIns.length) throw new SiteGuideInputError({ message: 'Built-in topics must have unique ids and contain at most 256 cards' });
  return { async run(input, _options = {}): Promise<GuideResult> {
    assertGuideInput(input, ports.appMap !== undefined);
    const loaded = await loadContributions({ ports, caller: input.caller, timeoutMs });
    const liveTopics = ports.appMap?.readTopics() ?? [];
    const combined = combineTopics({ builtIns: [...liveTopics, ...builtIns], contributions: loaded.contributions });
    const enrichment = combined.conflicts ? 'partial' : loaded.enrichment;
    const permitted = createPermissionGate({ ports, caller: input.caller, timeoutMs });
    const views = await buildViews({ topics: combined.topics, input, permitted });
    if (input.operation === 'explain' && views.length === 0) throw new SiteGuideInputError({ message: 'Topic unavailable. Call site_guide with operation overview for topics you may read.' });
    // Overview is discovery only; read fresh domain facts when a visible topic is explained.
    const facts = input.operation === 'explain' ? await readFacts({ ports, caller: input.caller, topicIds: views.map(view => view.id), timeoutMs }) : {};
    return { operation: input.operation, topics: views, facts, enrichment };
  } };
}

type GuideInput = Parameters<SiteGuide['run']>[0];
type Permitted = (permissions: readonly string[]) => Promise<boolean>;

function validTopicId(topic: unknown, hasAppMap: boolean): boolean {
  // Opaque host route ids can need more space than the legacy plugin topic id limit.
  return isGuideTopicId({ value: topic }) || (hasAppMap && typeof topic === 'string' && /^app-route-x-(?:[0-9a-f]{6})*$/.test(topic));
}

/** Refuses unknown operations, a topic on overview, and explain without a well-formed topic id. */
function assertGuideInput(input: GuideInput, hasAppMap: boolean): void {
  if (input.operation !== 'overview' && input.operation !== 'explain') throw new SiteGuideInputError({ message: 'operation must be overview or explain' });
  if (input.operation === 'overview' && input.topic !== undefined) throw new SiteGuideInputError({ message: 'topic is only accepted with operation explain' });
  if (input.operation === 'explain' && !validTopicId(input.topic, hasAppMap)) {
    throw new SiteGuideInputError({ message: 'explain requires a topic id from overview' });
  }
}

/** Reads plugin contributions within the deadline; any failure or over-limit result degrades to none. */
async function loadContributions({ ports, caller, timeoutMs }: { ports: SiteGuidePorts; caller: GuideCaller; timeoutMs: number }): Promise<{ contributions: readonly GuideContribution[]; enrichment: GuideResult['enrichment'] }> {
  if (!ports.loadContributions) return { contributions: [], enrichment: 'ok' };
  try {
    const loaded = await boundedRead(() => ports.loadContributions!({ caller }), timeoutMs);
    if (loaded.items.reduce((count, item) => count + item.topics.length, 0) > 256) throw new SiteGuideInputError({ message: 'Too many contributed topics' });
    return { contributions: loaded.items, enrichment: loaded.refusals.length ? 'partial' : 'ok' };
  } catch { return { contributions: [], enrichment: 'unavailable' }; }
}

/** Per-request authorization cache: each permission is asked at most once, in first-use order. */
function createPermissionGate({ ports, caller, timeoutMs }: { ports: SiteGuidePorts; caller: GuideCaller; timeoutMs: number }, _options = {}): Permitted {
  // Granted permissions consulted for this result, rather than an inventory of the caller's roles.
  // Keep these decisions internal so partial checks cannot be mistaken for a complete grant list.
  const decisions = new Map<string, Promise<boolean>>();
  const allowed = (permission: string): Promise<boolean> => {
    let decision = decisions.get(permission);
    if (!decision) {
      // Failed authorization is denial, never an excuse to expose a card or run its read.
      decision = boundedRead(() => ports.authorize({ caller, permission }), timeoutMs).catch(() => false);
      decisions.set(permission, decision);
    }
    return decision;
  };
  return async permissions => (await Promise.all(permissions.map(allowed))).every(Boolean);
}

/** Visible cards in topic order; explain narrows to the requested id and adds its permitted details. */
async function buildViews({ topics, input, permitted }: { topics: readonly { topic: GuideTopic; source: string }[]; input: GuideInput; permitted: Permitted }): Promise<GuideTopicView[]> {
  const views: GuideTopicView[] = [];
  for (const entry of topics) {
    const requested = input.operation !== 'explain' || entry.topic.id === input.topic;
    if (!requested || !await permitted(entry.topic.permissions)) continue;
    const view: GuideTopicView = { id: entry.topic.id, title: entry.topic.title, summary: entry.topic.summary, source: entry.source };
    views.push(input.operation === 'explain' ? await explainView({ view, topic: entry.topic, permitted }) : view);
  }
  return views;
}

async function explainView({ view, topic, permitted }: { view: GuideTopicView; topic: GuideTopic; permitted: Permitted }): Promise<GuideTopicView> {
  const pointers = await withoutForbidden({ items: topic.pointers, permitted });
  const workflows = await withoutForbidden({ items: topic.workflows, permitted });
  return { ...view, explanation: topic.explanation, pointers, workflows };
}

/** Keeps items whose permissions are all granted, asked one item at a time, minus their gates. */
async function withoutForbidden<T extends { readonly permissions: readonly string[] }>({ items, permitted }: { items: readonly T[]; permitted: Permitted }): Promise<Omit<T, 'permissions'>[]> {
  const kept: Omit<T, 'permissions'>[] = [];
  for (const { permissions, ...item } of items) if (await permitted(permissions)) kept.push(item);
  return kept;
}

/** One bulk facts read for the visible topics; failure marks each of them unavailable. */
async function readFacts({ ports, caller, topicIds, timeoutMs }: { ports: SiteGuidePorts; caller: GuideCaller; topicIds: readonly string[]; timeoutMs: number }): Promise<Readonly<Record<string, GuideFact>>> {
  const unavailable = { status: 'unavailable' } as const;
  try {
    const read = await boundedRead(() => ports.facts.read({ caller, topics: topicIds }), timeoutMs);
    // A facts adapter returning an unrelated section cannot disclose it through this tool.
    return Object.fromEntries(topicIds.map(id => [id, read[id] ?? { ...unavailable }]));
  } catch { return Object.fromEntries(topicIds.map(id => [id, { ...unavailable }])); }
}

const MINIMAL_TOPICS: readonly GuideTopic[] = [{
  id: 'site', title: 'How this site works', summary: 'Learn the available building blocks before planning or building.',
  explanation: 'Read the live facts, then consult the host topics and their tools. Missing or forbidden facts are unknown, not disabled capabilities.',
  permissions: [], pointers: [], workflows: [],
}];
