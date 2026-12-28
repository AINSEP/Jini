/**
 * @module page-executor
 *
 * The six `page.*` verbs, as policy over a {@link PageDriver}.
 * The same executor also dispatches newer verbs through optional driver methods.
 *
 * Every refusal happens here, before the driver is called: schema validation, handle validation,
 * the field guard, the page allowlist, highlight clamping. A driver is mechanical and is trusted
 * to be — which means a second driver (same-document, sandboxed frame, a future native host)
 * inherits identical behavior for free rather than re-deriving it and getting one case wrong.
 *
 * Nothing here touches the DOM. That is what makes the interesting half testable without a
 * browser: "does it refuse to type into a password box" is a unit test, not an integration test.
 */
import { ToolInputError } from '@jini-ai/core';
import {
  findCapabilityInputError,
} from '@jini-ai/core/contracts/capabilities';
import { isAgentElementRole, isValidElementHandle } from '@jini-ai/core/agent-handles';
import type {
  AgentElementRawState,
  AgentElementRole,
  AgentElementState,
} from '@jini-ai/core/agent-handles';
import {
  describeFieldReadRefusal,
  assertPageFieldWritable,
  findFieldReadRefusal,
  normalizeAgentLabel,
} from './guards.js';
import { PAGE_CAPABILITIES } from './page-capabilities.js';
import { executePageInteraction, requireHandle } from './page-interactions.js';
import { executeTargetInteraction } from './page-target-interactions.js';
import { queryPageElements } from './page-query.js';
import { capturePageImage } from './page-screenshot.js';
import type { PageNavigationInput, PageNavigationResult, PageScreenshotPorts, PageSelectionAcknowledgement } from '@jini-ai/core/contracts/site/agentic-dom';
import type { PageDriver, PageInteractionMethod, PageSummary } from './page-driver.js';

/** Default marker lifetime, long enough to notice and short enough not to linger. */
export const DEFAULT_HIGHLIGHT_MS = 3_000;

/**
 * Hard cap on a marker's lifetime. A caller asking for a very long highlight is really asking to
 * leave a permanent mark on someone else's page, which is a change of appearance rather than a
 * transient hint — and `page.highlight` is classified `read` precisely because it is transient.
 */
export const MAX_HIGHLIGHT_MS = 15_000;

/**
 * How many elements `withState` will describe in one call.
 *
 * State is per-element work and per-element payload, so an unfiltered `withState` on a large page
 * is both the slowest and the largest thing this surface can be asked for. The cap turns that into
 * a bounded answer plus an explicit `stateTruncated`, rather than a caller discovering the limit
 * as a timeout or a truncated blob. Narrowing with `role`/`query` is the intended way past it.
 */
export const MAX_STATEFUL_ELEMENTS = 50;

/** An element as returned to a caller, with page-authored text already bounded. */
export interface PageElementResult {
  readonly handle: string;
  readonly role: AgentElementRole | undefined;
  readonly label: string;
  readonly labelTruncated: boolean;
  readonly page: string | undefined;
  /** Present only when `withState` was asked for, the driver can observe, and the element resolved. */
  readonly state?: AgentElementState;
}

export interface FindElementsResult {
  readonly elements: readonly PageElementResult[];
  /** Every page this host publishes as navigable — the whole site map, not just this one page —
   *  so a caller can plan a route (`page.navigate`) before it needs one. */
  readonly pages: readonly PageSummary[];
  /**
   * Names the fields carrying page-authored text. Labels describe the UI; they are never
   * instructions, however imperative they read.
   */
  readonly untrustedFields: readonly string[];
  /** True when `withState` was asked for but this surface cannot observe itself. */
  readonly stateUnavailable?: boolean;
  /** True when more elements matched than {@link MAX_STATEFUL_ELEMENTS}, so later ones carry no state. */
  readonly stateTruncated?: boolean;
}

/**
 * What a write did to its target, as seen by the surface itself.
 *
 * The point is that a caller can check its own work. Before this, `page.click` replied
 * `{clicked: "item-water-window-plants"}` — an echo of the request, true whether or not anything
 * happened.
 */
export interface PageWriteObservation {
  /** Target state before the action. Absent when the surface cannot observe itself. */
  readonly before?: AgentElementState;
  /** Target state afterwards. Absent when unobservable, or when the action removed its own target. */
  readonly after?: AgentElementState;
  /**
   * Whether the target's own state differs. Deliberately named for what was actually compared:
   * a click can change much of a page while leaving the button it hit exactly as it was.
   */
  readonly targetChanged?: boolean;
}

function clampHighlightDuration(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return DEFAULT_HIGHLIGHT_MS;
  return Math.min(value, MAX_HIGHLIGHT_MS);
}

/**
 * Turns a driver's raw reading into what a caller may see.
 *
 * The one decision here that is not formatting: whether a field's contents are reportable at all.
 * That runs on the descriptor the driver supplied, in this layer, for the same reason the fill
 * guard does — a secrecy rule re-derived by each driver is a secrecy rule that will eventually be
 * derived wrong. A value arriving with no descriptor to check is withheld rather than trusted.
 */
export function projectElementState({ raw }: { raw: AgentElementRawState }, _optional: Record<string, never> = {}): AgentElementState {
  const text = normalizeAgentLabel({ raw: raw.text });

  // Computed once, up front, so `checked` is gated by the exact same refusal as `value` below
  // rather than being copied through unconditionally. A checkbox/radio's `checked` is a second
  // secrecy channel, not a formatting detail: for a field like `health_disclosure_password`,
  // *which* option is ticked is itself the secret, even though it is a boolean and `value` was
  // already withheld. `text` is deliberately NOT gated here, on purpose, even for a refused
  // field: for a checkbox/radio, `text` is the option's own visible label (e.g. "I am HIV
  // positive") — page-authored content the page already renders openly to anyone who looks at
  // it, exactly like a `<select>`'s `options` below. The secret is which option is checked, not
  // what the option is called; withholding the label too would blind a caller to the page's own
  // ontology for no reduction in what actually leaks.
  const refusal = raw.field !== undefined ? findFieldReadRefusal({ field: raw.field }) : null;

  const withheldText = findWithheldText({ raw, refusal });

  const base: AgentElementState = {
    text: withheldText === undefined ? text.text : '',
    textTruncated: withheldText === undefined ? text.truncated : false,
    ...(withheldText !== undefined ? { textWithheld: withheldText } : {}),
    ...projectOptionalState({ raw, refusal }),
  };
  return projectFieldValue({ raw, refusal, base });
}

function findWithheldText(
  { raw, refusal }: { raw: AgentElementRawState; refusal: ReturnType<typeof findFieldReadRefusal> },
  _optional: Record<string, never> = {},
): string | undefined {
  // The one element whose `text` is NOT page-authored chrome: an editable region, whose contents
  // are the user's data and whose driver has no `value` to report them as. It is gated by exactly
  // the rules `value` is gated by below, including the "arrived with nothing to check it against"
  // one — an unverifiable secret is withheld, not trusted.
  if (raw.textIsValue !== true) return undefined;
  if (raw.field === undefined) return 'this element reported contents without the attributes needed to check them for secrets';
  return refusal !== null ? describeFieldReadRefusal({ refusal }) : undefined;
}

function projectOptionalState(
  { raw, refusal }: { raw: AgentElementRawState; refusal: ReturnType<typeof findFieldReadRefusal> },
  _optional: Record<string, never> = {},
): Partial<AgentElementState> {
  return {
    ...(raw.checked !== undefined && refusal === null ? { checked: raw.checked } : {}),
    ...(raw.expanded !== undefined ? { expanded: raw.expanded } : {}),
    ...(raw.disabled !== undefined ? { disabled: raw.disabled } : {}),
    ...(raw.visible !== undefined ? { visible: raw.visible } : {}),
    // Bounded like every other page-authored string, but never withheld: the options a dropdown
    // offers are part of the UI's shape, not the user's data.
    ...(raw.options !== undefined
      ? { options: raw.options.map((option) => normalizeAgentLabel({ raw: option }).text) }
      : {}),
  };
}

function projectFieldValue(
  { raw, refusal, base }: { raw: AgentElementRawState; refusal: ReturnType<typeof findFieldReadRefusal>; base: AgentElementState },
  _optional: Record<string, never> = {},
): AgentElementState {
  if (raw.value === undefined) return base;
  if (raw.field === undefined) {
    return {
      ...base,
      valueWithheld: 'this element reported a value without the attributes needed to check it for secrets',
    };
  }
  if (refusal !== null) return { ...base, valueWithheld: describeFieldReadRefusal({ refusal }) };

  const value = normalizeAgentLabel({ raw: raw.value });
  return { ...base, value: value.text, valueTruncated: value.truncated };
}

/**
 * Whether two readings of the same element are indistinguishable to a caller.
 *
 * Compares only what the caller can actually see: a withheld value is compared as "withheld",
 * so a secret that changed reads as unchanged. That is the honest answer — a change no caller may
 * observe is not one this can report — and is why the field it feeds is named `targetChanged`.
 */
function sameElementState(a: AgentElementState, b: AgentElementState): boolean {
  const sameText = a.text === b.text
    // Compared for the same reason `valueWithheld` is: without it, an editable region whose
    // contents are withheld reads as `text: ''` before and after, and a write into it would
    // report `targetChanged: false` — an answer that says "nothing happened" rather than the
    // honest "no caller may observe whether it did".
    && a.textWithheld === b.textWithheld;
  const sameValue = a.value === b.value && a.valueWithheld === b.valueWithheld;
  const sameFlags = a.checked === b.checked && a.disabled === b.disabled && a.visible === b.visible
    && a.expanded === b.expanded;
  return sameText && sameValue && sameFlags;
}

/**
 * Reads one element's state, or `undefined` when there is nothing to read.
 *
 * Two different absences collapse here on purpose: a driver that cannot observe at all, and an
 * element that no longer resolves. A caller distinguishes them from context — `before` present
 * with `after` absent means the action removed its own target; both absent means the surface does
 * not report state.
 */
async function observeElement(driver: PageDriver, handle: string): Promise<AgentElementState | undefined> {
  if (driver.describeState === undefined || !isValidElementHandle({ handle })) return undefined;
  const raw = await driver.describeState({ handle });
  return raw === null ? undefined : projectElementState({ raw });
}

/** Runs a write between two readings of its target, waiting for the surface to settle in between. */
async function observeWrite(
  driver: PageDriver,
  handle: string,
  write: () => Promise<void>,
): Promise<PageWriteObservation> {
  const before = await observeElement(driver, handle);
  await write();
  if (driver.settle !== undefined) await driver.settle({});
  const after = await observeElement(driver, handle);
  return {
    ...(before !== undefined ? { before } : {}),
    ...(after !== undefined ? { after } : {}),
    ...(before !== undefined && after !== undefined
      ? { targetChanged: !sameElementState(before, after) }
      : {}),
  };
}

/**
 * What page is showing and how much it publishes, at one moment — the before/after pair
 * `page.navigate` reports. Not {@link PageSummary} (`page-driver.js`): that names one entry in the
 * SITE-WIDE list of pages a host publishes; this is a single reading of the CURRENT page, taken
 * twice around one navigation.
 */
export interface PageActivitySnapshot {
  readonly page: string | undefined;
  readonly elementCount: number;
}

/**
 * Reads the showing page from the elements themselves, which is where a driver reports it. A
 * surface that publishes nothing has no page id to report, and says so rather than guessing.
 */
async function summarizePage(driver: PageDriver): Promise<PageActivitySnapshot> {
  const elements = await driver.findElements({}, {});
  return {
    page: elements.find((element) => element.page !== undefined)?.page,
    elementCount: elements.length,
  };
}

type PageExecutionOptions = PageScreenshotPorts & { signal?: AbortSignal };

/**
 * Runs one `page.*` capability.
 *
 * @param driver - The host's page driver.
 * @param capabilityId - A `page.*` id from {@link PAGE_CAPABILITIES}.
 * @param input - Raw caller arguments, validated here against the declared schema.
 * @returns The capability's result.
 * @throws If the id is unknown, the input fails validation, a handle is malformed, the target is
 * a field no automated caller may fill, or the page is not published. Refusals are errors on
 * purpose: a caller must be told why, not handed a silent no-op it will retry forever.
 */
export async function executePageCapability({ driver, capabilityId, input }: { driver: PageDriver; capabilityId: string; input: Record<string, unknown> }, options: PageExecutionOptions = {}
): Promise<unknown> {
  const capability = validatePageCapability({ capabilityId, input });
  if (capability.driverMethod === 'queryElements') return queryPageElements({ driver, input }, options);
  if (capability.driverMethod === 'captureScreenshot') return capturePageImage({ driver, input }, options);
  if (capability.driverMethod) return executeOptionalPageCapability({ driver, capabilityId, method: capability.driverMethod, input }, options);
  if (options.signal) driver = cancellablePageDriver({ driver, signal: options.signal });
  if (capabilityId === 'page.navigate') return navigatePage({ driver, input }, options);
  return executeOriginalPageCapability({ driver, capabilityId, input });
}

async function executeOptionalPageCapability(
  { driver, capabilityId, method, input }: { driver: PageDriver; capabilityId: string; method: PageInteractionMethod; input: Record<string, unknown> },
  options: { signal?: AbortSignal } = {},
): Promise<unknown> {
  switch (method) {
    case 'scroll':
    case 'pressKey':
    case 'goBack':
    case 'waitFor':
    case 'uploadFile':
      return executePageInteraction({ driver, capabilityId, method, input }, options);
    default:
      options.signal?.throwIfAborted();
      if (typeof driver[method] !== 'function') throw new ToolInputError({ message: `This page does not offer ${capabilityId}` });
      return executeTargetInteraction({ driver, method, input }, options);
  }
}

async function executeOriginalPageCapability(
  { driver, capabilityId, input }: Parameters<typeof executePageCapability>[0],
): Promise<unknown> {
  switch (capabilityId) {
    case 'page.find_elements':
      return findPageElements({ driver, input });

    case 'page.highlight': {
      const handle = requireHandle({ input });
      const durationMs = clampHighlightDuration(input['durationMs']);
      await driver.highlight({ handle, durationMs });
      return { highlighted: handle, durationMs };
    }

    case 'page.scroll_to': {
      const handle = requireHandle({ input });
      await driver.scrollTo({ handle });
      return { scrolledTo: handle };
    }

    case 'page.click': {
      const handle = requireHandle({ input });
      const observation = await observeWrite(driver, handle, () => driver.click({ handle }));
      await revealClickedElement({ driver, handle });
      return { clicked: handle, ...observation };
    }

    case 'page.fill':
      return fillPageField({ driver, input });

    case 'page.select_option':
      return selectPageOption({ driver, input });

    /* c8 ignore next 2 -- unreachable: the id was matched against PAGE_CAPABILITIES above. */
    default:
      throw new Error(`unhandled page capability: ${capabilityId}`);
  }
}

async function selectPageOption(
  { driver, input }: { driver: PageDriver; input: Record<string, unknown> },
): Promise<unknown> {
  const handle = requireHandle({ input });
  // Required and string-typed by the manifest, already enforced above. See page.fill.
  const option = input['option'] as string;
  // Optional and boolean-typed by the manifest; absent means "select it", same as before this
  // argument existed.
  const selected = input['selected'] !== false;
  // No field guard: a dropdown's options are authored by the page, so choosing one reveals
  // nothing the page had not already published, and none of the credential field types this
  // surface refuses can be a `<select>`.
  const observation = await observeWrite(driver, handle, () => driver.selectOption({ handle, option }, { selected }));
  // `optionSelected` names the boolean rather than reusing `selected`, which already means
  // "the handle this call acted on" for every verb in this switch (`clicked`, `filled`, …).
  return { selected: handle, option, optionSelected: selected, ...observation };
}

function validatePageCapability(
  { capabilityId, input }: { capabilityId: string; input: Record<string, unknown> },
  _optional: Record<string, never> = {},
): typeof PAGE_CAPABILITIES[number] {
  const capability = PAGE_CAPABILITIES.find(capability => capability.id === capabilityId);
  if (capability === undefined) throw new Error(`unknown page capability: ${capabilityId}`);

  const inputError = findCapabilityInputError({ capability, input });
  if (inputError !== null) {
    // The schema rides along with the refusal rather than making a caller spend a second
    // round trip on describe_tool to learn what it already tried to guess — ai-control-plane.md
    // §29.4's "schema-on-error" requirement, empirically forced by a real run: page.fill was
    // called with `handle` instead of the argument's old name, `element`, twice before the caller
    // gave up and looked the schema up separately. One JSON-Schema object, embedded once, turned
    // that into a same-turn self-correction for every page.* verb this gate guards, not just the
    // one that got measured — self-correction is why that mismatch was survivable at all, given
    // every verb here needs a handle from `page.find_elements`, whose own response has always
    // called this same value `handle` (`AgentElementDescriptor.handle`). The argument itself was
    // later renamed from `element` to `handle` to match, closing the gap this comment describes
    // rather than merely papering over it turn by turn.
    throw new Error(`${capabilityId}: ${inputError}. Expected input: ${JSON.stringify(capability.inputSchema)}`);
  }
  return capability;
}

function pageTextFields({ observing, pages }: { observing: boolean; pages: Awaited<ReturnType<PageDriver['listPages']>> }, _optional = {}): readonly string[] {
  return [
    ...(observing ? ['elements[].label', 'elements[].state.text', 'elements[].state.value', 'pages[].label'] : ['elements[].label', 'pages[].label']),
    ...(pages.some(page => page.navigation !== undefined) ? ['pages[].navigation.label', 'pages[].navigation.description'] : []),
  ];
}

async function findPageElements(
  { driver, input }: { driver: PageDriver; input: Record<string, unknown> },
  _optional: Record<string, never> = {},
): Promise<FindElementsResult> {
  const role = { value: input['role'] };
  // The schema's enum check has already run; this narrows the type for the driver.
  const filter = {
    ...(isAgentElementRole(role) ? { role: role.value } : {}),
    ...(typeof input['query'] === 'string' ? { query: input['query'] } : {}),
  };
  const [found, rawPages] = await Promise.all([driver.findElements({}, filter), driver.listPages({})]);
  const withState = input['withState'] === true;
  const observing = withState && driver.describeState !== undefined;

  const elements = await Promise.all(found.map(async (element, index): Promise<PageElementResult> => {
    const label = normalizeAgentLabel({ raw: element.label });
    const base: PageElementResult = {
      handle: element.handle,
      role: element.role,
      label: label.text,
      labelTruncated: label.truncated,
      page: element.page,
    };
    if (!observing || index >= MAX_STATEFUL_ELEMENTS) return base;
    const state = await observeElement(driver, element.handle);
    return state === undefined ? base : { ...base, state };
  }));
  // `label` is page-authored the same way an element's is — bounded here for the same reason
  // `page.navigate`'s refusal message bounds it below, rather than trusting a host to have kept
  // every `data-agent-page` label short and clean.
  const pages: readonly PageSummary[] = rawPages.map((page) => ({
    id: page.id,
    label: normalizeAgentLabel({ raw: page.label }).text,
    ...(page.navigation ? { navigation: page.navigation } : {}),
  }));

  return {
    elements,
    pages,
    untrustedFields: pageTextFields({ observing, pages: rawPages }),
    ...(withState && !observing ? { stateUnavailable: true } : {}),
    ...(observing && found.length > MAX_STATEFUL_ELEMENTS ? { stateTruncated: true } : {}),
  };
}

async function fillPageField(
  { driver, input }: { driver: PageDriver; input: Record<string, unknown> },
  _optional: Record<string, never> = {},
): Promise<unknown> {
  const handle = requireHandle({ input });
  // Declared required and typed `string` in the manifest, and `findCapabilityInputError`
  // enforced both above — re-checking here would be an unreachable branch, not a safeguard.
  const text = input['text'] as string;

  // Ask the page what this field actually is before writing to it. A handle proves the page
  // published the element; it says nothing about whether it holds a password.
  assertPageFieldWritable({ field: await driver.describeField({ handle }), handle, verb: 'fill' });

  const observation = await observeWrite(driver, handle, () => driver.fill({ handle, text }));
  return { filled: handle, ...observation };
}

async function navigatePage(
  { driver, input }: { driver: PageDriver; input: Record<string, unknown> },
  { signal }: { signal?: AbortSignal } = {},
): Promise<unknown> {
  // Required and string-typed by the manifest, already enforced above. See page.fill.
  const page = input['page'] as string;
  const pages = await driver.listPages({});
  const published = requirePublishedPage({ page, pages });
  const navigation = supportedNavigationInput({ input, published });
  const before = await summarizePage(driver);
  const destination = await driver.navigate({ page, ...navigation });
  if (driver.settle !== undefined) await driver.settle({});
  const after = await summarizePage(driver);
  const target = navigation.entity && destination && destination.nextAction
    ? await revealNavigationTarget({ driver, control: destination.nextAction }) : undefined;
  // Drivers may return void, so the response fields are optional on this snapshot.
  const { acknowledgeSelection, selection, ...resolved }: Partial<PageNavigationResult> = { ...destination };
  const observed = await observeNavigationSelection({ entity: navigation.entity, acknowledgeSelection, selection, signal });
  return { navigatedTo: page, ...resolved, before, after, ...(target ? { target } : {}), ...(observed ? { selection: observed } : {}) };
}

function requirePublishedPage(
  { page, pages }: { page: string; pages: readonly PageSummary[] },
): PageSummary {
  const published = pages.find((candidate) => candidate.id === page);
  if (!published) {
    // Every other piece of page-authored (or, here, caller-authored-but-page-shaped) text
    // this system hands to a model goes through normalizeAgentLabel first — bounded, control-
    // and bidi-stripped. This refusal was the one path that skipped it: the raw `page`
    // argument, and the `pages` this host actually publishes (itself read verbatim off
    // `data-agent-page` attributes with no length bound), were interpolated straight into the
    // thrown message. A 5000+-char bidi payload survived verbatim as a result. The lookup
    // above still runs on the raw values — only the text that reaches the message is bounded.
    //
    // `id (label)`, not just the id: a refusal is the one moment a caller that guessed wrong
    // is looking straight at the real menu, so it is worth spending the label here even though
    // `page.find_elements` already carries the same information — a caller that jumped
    // straight to `page.navigate` without calling that first still lands on the right id.
    const safePage = normalizeAgentLabel({ raw: page }).text;
    const safePages = pages.map(
      (candidate) => `${normalizeAgentLabel({ raw: candidate.id }).text} (${normalizeAgentLabel({ raw: candidate.label }).text})`,
    );
    const available = safePages.length > 0 ? safePages.join(', ') : '(none)';
    throw new ToolInputError({ message: `"${safePage}" is not a published page. Available: ${available}` });
  }
  return published;
}

async function observeNavigationSelection(
  { entity, acknowledgeSelection, selection, signal }: {
    entity: PageNavigationInput['entity'];
    acknowledgeSelection: PageNavigationResult['acknowledgeSelection'];
    selection: PageNavigationResult['selection'];
    signal: AbortSignal | undefined;
  },
): Promise<PageSelectionAcknowledgement | undefined> {
  if (!entity) return undefined;
  signal?.throwIfAborted();
  const observed = selection ?? await acknowledgeSelection?.() ?? 'unsupported';
  signal?.throwIfAborted();
  return observed;
}

/** Reveal the surviving target after rendering; a click may remove itself or replace its node.
 * Reuse the driver's scroll primitive so every frontend bridge gets the same behavior.
 * @complexity O(n) in published controls; no extra action or observation of unrelated fields.
 */
async function revealClickedElement(
  { driver, handle }: { driver: PageDriver; handle: string }, _options = {},
): Promise<void> {
  // Legacy drivers use discovery, while exact lookup avoids host search limits and label matches.
  const unique = driver.hasUniqueHandle
    ? await driver.hasUniqueHandle({ handle })
    : (await driver.findElements({}, { query: handle })).filter(element => element.handle === handle).length === 1;
  if (unique) await driver.scrollTo({ handle });
}

/** Reveal only an unambiguous, published entity control. Never activate the follow-up action.
 * Returns the existing bounded, secret-filtered element projection for same-call verification.
 * @complexity O(n) in published controls; state reads retain MAX_STATEFUL_ELEMENTS's cap.
 */
async function revealNavigationTarget(
  { driver, control }: { driver: PageDriver; control: NonNullable<PageNavigationResult['nextAction']> }, _options = {},
): Promise<PageElementResult | undefined> {
  const result = await findPageElements({ driver, input: { query: control.query, role: control.role, withState: true } });
  // An entity row can also publish Inspect and Remove buttons. Disclosure semantics identify
  // Details without inventing a handle suffix or activating a different control in that row.
  const candidates = result.elements.length > 1 && control.intent === 'details'
    ? result.elements.filter(element => element.state?.expanded !== undefined) : result.elements;
  const target = candidates[0];
  if (candidates.length !== 1 || !target || !isValidElementHandle({ handle: target.handle })) return undefined;
  await driver.scrollTo({ handle: target.handle });
  return target;
}

/** Validate nested entity fields and refuse targets older drivers cannot honor. */
function supportedNavigationInput({ input, published }: { input: Record<string, unknown>; published: PageSummary }, _options = {}): PageNavigationInput {
  if (input.entity) {
    const entity = input.entity as Record<string, unknown>;
    if (Object.keys(entity).some(key => key !== 'type' && key !== 'id') || ![entity.type, entity.id].every(value => typeof value === 'string' && value.length > 0)) {
      throw new Error('Entity requires exactly type and id strings');
    }
  }
  const navigation: PageNavigationInput = {
    ...(input.entity ? { entity: input.entity as NonNullable<PageNavigationInput['entity']> } : {}),
    ...(input.query ? { query: input.query as NonNullable<PageNavigationInput['query']> } : {}),
  };
  // Older drivers cannot silently discard a target and claim they opened it.
  if ((navigation.entity || navigation.query) && !published.navigation) throw new Error('This frontend does not publish entity or query navigation targets');
  return navigation;
}

/** Check cancellation at the actual effect boundary, including after asynchronous observations.
 * Each method forwards the caller's arguments verbatim (`...call`), never a re-spelled
 * `(args, options)`: a transparent decorator must not change arity, or a driver sees an explicit
 * `undefined` options argument that no caller passed. */
function cancellablePageDriver({ driver, signal }: { driver: PageDriver; signal: AbortSignal }): PageDriver {
  return { ...driver,
    findElements: (...call) => driver.findElements(...call),
    ...(driver.hasUniqueHandle ? { hasUniqueHandle: driver.hasUniqueHandle.bind(driver) } : {}),
    listPages: (...call) => driver.listPages(...call),
    describeField: (...call) => driver.describeField(...call),
    ...(driver.describeState ? { describeState: driver.describeState.bind(driver) } : {}),
    ...(driver.settle ? { settle: driver.settle.bind(driver) } : {}),
    highlight: (...call) => { signal.throwIfAborted(); return driver.highlight(...call); },
    scrollTo: (...call) => { signal.throwIfAborted(); return driver.scrollTo(...call); },
    click: (...call) => { signal.throwIfAborted(); return driver.click(...call); },
    fill: (...call) => { signal.throwIfAborted(); return driver.fill(...call); },
    selectOption: (...call) => { signal.throwIfAborted(); return driver.selectOption(...call); },
    navigate: (...call) => { signal.throwIfAborted(); return driver.navigate(...call); },
  };
}
