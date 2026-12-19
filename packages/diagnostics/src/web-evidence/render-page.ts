import { REAL_CAPTURE_CLOCK, type CaptureClock } from "./capture-clock.js";
import { PageWorkBudget, PageWorkDeadline, PageWorkTimeout } from "./page-work-budget.js";
import { isSameOriginUrl } from "./same-origin.js";
import { MAX_REDIRECT_HOPS, isMainFrameNavigation, type RequestRouter, type RouteLike } from "./request-guard.js";

/** Structural browser ports shared by evidence, public reading and screenshots. No vendor SDK. */
export interface RenderResponse { status(): number; url?(): string; headers?(): Record<string, string> }
export interface RenderLocator {
  first(): RenderLocator;
  count(): Promise<number>;
  click(options?: { timeout?: number }): Promise<void>;
  isVisible?(): Promise<boolean>;
}
export interface RenderPage {
  goto(url: string, options: { waitUntil: "domcontentloaded"; timeout: number }): Promise<RenderResponse | null>;
  evaluate(expression: string): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  waitForLoadState?(state: "load", options: { timeout: number }): Promise<void>;
  waitForSelector?(selector: string, options: { state: "visible"; timeout: number }): Promise<unknown>;
  locator?(selector: string): RenderLocator;
  title(): Promise<string>;
  url?(): string;
  screenshot?(options: { type: "png" | "jpeg"; quality?: number; fullPage: boolean; clip?: { x: number; y: number; width: number; height: number }; timeout: number; animations: "disabled" }): Promise<Buffer>;
}
export interface RenderCookie {
  name: string; value: string; domain: string; path: string; expires: number;
  httpOnly: boolean; secure: boolean; sameSite: string;
}
export interface RenderContext {
  newPage(): Promise<RenderPage>;
  route(pattern: string, handler: (route: RouteLike & { continue?(): Promise<void> }) => Promise<void>): Promise<unknown>;
  routeWebSocket?(pattern: RegExp, handler: (socket: { close(): Promise<void> }) => unknown): Promise<unknown>;
  cookies?(): Promise<RenderCookie[]>;
  close(): Promise<void>;
}
export interface RenderBrowser {
  newContext(options?: Record<string, unknown>): Promise<RenderContext>;
  close(): Promise<void>;
}
/** Where ordinary work was when the soft deadline cut it short (see `RenderPageOptions.softDeadlineMs`). */
type TimedOutPhase = "dismiss" | "wait" | "load";
export interface RenderSession {
  page: RenderPage; context: RenderContext; response: RenderResponse | null;
  finalUrl: string; budget: PageWorkBudget;
  /** Set only when `consume` runs as the fallback: the page committed navigation but this step did not finish. */
  phaseTimedOut?: TimedOutPhase;
}
export interface RenderPageOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Time source for the budget, its timers and the hard stop; defaults to the real clock. */
  clock?: CaptureClock;
  /** Ordinary work (navigation, wait, load wait, cookie dismissal) must end this many ms after the start; it is
   * above 0 and below `timeoutMs`. If the page has committed navigation by then, `onSoftDeadline` decides what
   * happens; if not, the capture fails with a PageWorkTimeout at this time. A caller cancel never counts as this. */
  softDeadlineMs?: number;
  /** The only action: run `consume` once on the current page with what is left of `timeoutMs`
   * (`session.phaseTimedOut` says which step was cut short). It is what applies when `softDeadlineMs` is set. */
  onSoftDeadline?: "consume-current";
  /** CSS selector, or settle seconds (0–10). DOM content loaded always precedes this. */
  waitFor?: string | number;
  dismissCookieBanners?: boolean;
  /** Best-effort load wait after the settle/selector strategy, capped within the total deadline. */
  loadWaitMs?: number;
  /** Same-origin navigation is the default. Public mode requires a pinned-transport router. */
  originPolicy?: "same-origin" | "public";
  originBaseUrl?: string;
  /** Only viewport/device settings cross this boundary; saved storage/credentials are discarded. */
  contextOptions?: Record<string, unknown>;
  router?: RequestRouter;
  /** Observe the attempt immediately; an optional returned hook records a later guard refusal. */
  onRequest?: (required: { route: RouteLike; blocked: boolean }) => void | ((required: { reason: string }) => void);
}

/** Stable safe code for a renderer behind a port; no resolved peer or target path is exposed. */
export class RenderRequestRefused extends Error {
  readonly code = "WEB_RENDER_REFUSED";
  constructor(_required: Record<string, never>, _options = {}) { super("Navigation refused by the egress guard"); }
}

/** Origin-only refusal metadata lets collectors retain their existing off-origin skip result. */
export class OffOriginNavigationError extends Error {
  readonly origin: string;
  constructor({ url }: { url: string }) {
    const origin = new URL(url).origin;
    super(`Off-origin navigation refused: ${origin} is outside the rendered site's origin`);
    this.origin = origin;
  }
}

/** Narrow known consent controls: never click a generic page-wide 'close' or 'accept' button. */
export const COOKIE_DISMISS_SELECTORS = [
  "#onetrust-accept-btn-handler", "#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll",
  "button#cookie-accept", "button[aria-label='Accept cookies']", "button[aria-label='Accept all cookies']",
  "[role='dialog']:has-text('cookie') button:has-text('Accept all')",
  "[role='dialog']:has-text('cookie') button[aria-label='Close']",
  "[id*='cookie'] button:has-text('Accept')", "[class*='cookie'] button:has-text('Accept all')",
  "#onetrust-close-btn-container button", "[id*='cookie'] button[aria-label='Close']", "[class*='cookie'] button[aria-label='Close']",
] as const;

/** Click the first visible known cookie control; absence or a disappearing banner is harmless.
 * @complexity O(k), k is the fixed selector list; clicks use the same total page budget. */
export async function dismissCookieBanners({ page, budget }: { page: RenderPage; budget: PageWorkBudget }, _options = {}): Promise<boolean> {
  if (!page.locator) return false;
  for (const selector of COOKIE_DISMISS_SELECTORS) {
    if (await clickIfShown({ page, selector, budget })) return true;
  }
  return false;
}

/** One known control: missing, hidden or failing lookups move on; only the page budget ends the search. */
async function clickIfShown({ page, selector, budget }: { page: RenderPage; selector: string; budget: PageWorkBudget }): Promise<boolean> {
  try {
    const locator = page.locator!(selector).first();
    if (await budget.run({ work: () => locator.count() }) === 0) return false;
    if (locator.isVisible && !await budget.run({ work: () => locator.isVisible!() })) return false;
    await budget.run({ work: () => locator.click({ timeout: Math.min(500, budget.remainingMs()) }) });
    return true;
  } catch (error) {
    if (error instanceof PageWorkTimeout) throw error;
    return false;
  }
}

/** Syntax boundary; address/DNS decisions belong exclusively to the pinned request router. */
function assertHttpUrl({ url }: { url: string }, _options = {}): void {
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error("Rendering requires an anonymous http(s) URL");
  }
}

type OriginPolicy = { originPolicy: "same-origin" | "public"; originBaseUrl: string };

function isOffOrigin({ url, originPolicy, originBaseUrl }: OriginPolicy & { url: string }): boolean {
  return originPolicy === "same-origin" && !isSameOriginUrl({ baseUrl: originBaseUrl, candidateUrl: url });
}

/** Every explicit target and the final URL pass the same syntax and origin boundary. */
function assertNavigable(required: OriginPolicy & { url: string }): void {
  assertHttpUrl(required);
  if (isOffOrigin(required)) throw new OffOriginNavigationError(required);
}

/** Only viewport/device settings cross into the fresh context. */
const CONTEXT_OPTION_KEYS = ["viewport", "deviceScaleFactor", "isMobile", "hasTouch", "javaScriptEnabled"];

async function openContext(
  { browser, budget, signal }: { browser: RenderBrowser; budget: PageWorkBudget; signal: AbortSignal },
  { contextOptions = {} }: RenderPageOptions,
): Promise<RenderContext> {
  return budget.run({ work: async () => {
    const allowed = Object.fromEntries(CONTEXT_OPTION_KEYS.filter(key => contextOptions[key] !== undefined).map(key => [key, contextOptions[key]]));
    // No storageState, recordVideo, recordHar or user-data dir: observed state never reaches disk.
    const opened = await browser.newContext({ ...allowed, ignoreHTTPSErrors: false, serviceWorkers: "block", acceptDownloads: false });
    // A context that opens after cancellation/deadline still belongs to this call.
    if (budget.remainingMs() <= 0 || signal.aborted) {
      void opened.close().catch(() => {});
      signal.throwIfAborted();
      throw budget.expiredError();
    }
    return opened;
  } });
}

/** Routes every context request; the returned reader names the origin of a refused main-frame navigation. */
async function guardRequests(
  { context, budget, originPolicy, originBaseUrl }: OriginPolicy & { context: RenderContext; budget: PageWorkBudget },
  { router, onRequest }: RenderPageOptions,
): Promise<() => string | undefined> {
  let refusedOrigin: string | undefined;
  await budget.run({ work: async () => { await context.routeWebSocket?.(/.*/, socket => socket.close().catch(() => {})); } });
  await budget.run({ work: () => context.route("**/*", async route => {
    const pending = route.request();
    const offOrigin = isMainFrameNavigation({ request: pending }) && isOffOrigin({ url: pending.url(), originPolicy, originBaseUrl });
    if (offOrigin) refusedOrigin = new URL(pending.url()).origin;
    // Public data methods belong to the router; evidence always refuses writes first.
    // (Public mode always has a router: renderPage refuses public rendering without one.)
    const blocked = offOrigin || (originPolicy !== "public" && !["GET", "HEAD"].includes(pending.method().toUpperCase()));
    const markBlocked = onRequest?.({ route, blocked });
    if (blocked) {
      await route.abort("blockedbyclient").catch(() => {});
      return;
    }
    if (router) {
      await routeThroughRouter({ router, route }, { markBlocked });
      return;
    }
    // Trusted own-origin evidence retains browser cookies, but never posts preferences or forms.
    if (!route.continue) throw new Error("Own-origin browser route cannot continue: the route port has no continue()");
    await route.continue();
  }) });
  return () => refusedOrigin;
}

function routeThroughRouter(
  { router, route }: { router: RequestRouter; route: RouteLike },
  { markBlocked }: { markBlocked?: void | ((required: { reason: string }) => void) },
): Promise<void> {
  const pending = route.request();
  return router.handle({
    request: () => pending, fulfill: options => route.fulfill(options),
    abort: async code => {
      // Redirect aborts are navigation control, not a refused network observation.
      if (code !== "aborted" && typeof markBlocked === "function") markBlocked({ reason: "aborted by the guarded browser request router (unsafe target, unsupported request or resource cap)" });
      await route.abort(code);
    },
  });
}

/** Explicit gotos only: a router-recorded main-frame redirect is vetted and navigated as a new hop. */
async function navigate(
  { page, budget, url, refusedOrigin, ...policy }: OriginPolicy & { page: RenderPage; budget: PageWorkBudget; url: string; refusedOrigin: () => string | undefined },
  options: RenderPageOptions,
): Promise<{ target: string; response: RenderResponse | null }> {
  for (let hop = 0, target = url; ; hop += 1) {
    assertNavigable({ url: target, ...policy });
    try {
      return { target, response: await budget.run({ work: () => page.goto(target, { waitUntil: "domcontentloaded", timeout: budget.remainingMs() }) }) };
    } catch (error) {
      target = nextHopAfterFailedGoto({ error, hop, target, refusedOrigin: refusedOrigin() }, options);
    }
  }
}

/** A failed goto is a refused origin, a recorded redirect to follow, a guard refusal, or the browser's own error. */
function nextHopAfterFailedGoto(
  { error, hop, target, refusedOrigin }: { error: unknown; hop: number; target: string; refusedOrigin: string | undefined },
  { router }: RenderPageOptions,
): string {
  if (refusedOrigin) throw new OffOriginNavigationError({ url: refusedOrigin });
  const next = router?.takeNavigationRedirect();
  if (next !== undefined && hop < MAX_REDIRECT_HOPS) return next;
  if (router?.report().navigationRefused) throw new RenderRequestRefused({});
  if (next !== undefined) {
    throw new Error(`Rendering stopped: ${new URL(target).origin} kept redirecting past the ${MAX_REDIRECT_HOPS}-hop limit`, { cause: error });
  }
  throw error;
}

/** A selector waits until visible; a number is a settle delay in seconds (zero or less waits for nothing). */
async function waitForSelectorOrDelay({ page, budget, waitFor }: { page: RenderPage; budget: PageWorkBudget; waitFor: string | number }): Promise<void> {
  if (typeof waitFor === "number") {
    if (waitFor > 0) await budget.run({ work: () => page.waitForTimeout(waitFor * 1000) });
    return;
  }
  if (!page.waitForSelector) throw new Error(`Rendering cannot wait for selector "${waitFor}": this browser port has no waitForSelector`);
  await budget.run({ work: () => page.waitForSelector!(waitFor, { state: "visible", timeout: budget.remainingMs() }) });
}

/** Cookie dismissal, the selector/settle strategy and the best-effort load wait, all within the page budget. */
async function settlePage(
  { page, budget, signal, progress }: { page: RenderPage; budget: PageWorkBudget; signal: AbortSignal; progress: OpenProgress },
  options: RenderPageOptions,
): Promise<void> {
  const { waitFor = 1.2, dismissCookieBanners: dismiss = false } = options;
  progress.phase = "dismiss";
  const dismissed = dismiss && await dismissCookieBanners({ page, budget });
  progress.phase = "wait";
  await waitForSelectorOrDelay({ page, budget, waitFor });
  progress.phase = "load";
  await waitForLoad({ page, budget, signal }, options);
  progress.phase = "dismiss";
  // Hydrated consent widgets can arrive during the settle/selector wait.
  if (dismiss && !dismissed && await dismissCookieBanners({ page, budget })) {
    await budget.run({ work: () => page.waitForTimeout(200) });
  }
}

async function waitForLoad({ page, budget, signal }: { page: RenderPage; budget: PageWorkBudget; signal: AbortSignal }, { loadWaitMs }: RenderPageOptions): Promise<void> {
  if (!loadWaitMs || !page.waitForLoadState) return;
  try {
    await budget.run({ work: () => page.waitForLoadState!("load", { timeout: Math.min(loadWaitMs, budget.remainingMs()) }) });
  } catch (error) {
    if (error instanceof PageWorkTimeout || signal.aborted) throw error;
    // A polling or slow resource must not prevent bounded best-effort evidence/capture.
  }
}

/** How far opening got: what the page committed, and the settle step in progress. */
interface OpenProgress {
  committed?: { page: RenderPage; response: RenderResponse | null; target: string };
  phase: TimedOutPhase;
}

const originPolicyOf = ({ url }: { url: string }, options: RenderPageOptions): OriginPolicy =>
  ({ originPolicy: options.originPolicy ?? "same-origin", originBaseUrl: options.originBaseUrl ?? url });

/** The session for a committed page; its final URL passes the same origin boundary on every path. */
function sessionOf(
  { context, budget, committed: { page, response, target } }: { context: RenderContext; budget: PageWorkBudget; committed: NonNullable<OpenProgress["committed"]> },
  policy: OriginPolicy,
): RenderSession {
  const finalUrl = page.url?.() ?? response?.url?.() ?? target;
  assertNavigable({ url: finalUrl, ...policy });
  return { page, context, response, finalUrl, budget };
}

/** Guard, navigate and settle the page; the session's final URL passes the same origin boundary. */
async function openSession(
  { context, budget, signal, url, progress }: { context: RenderContext; budget: PageWorkBudget; signal: AbortSignal; url: string; progress: OpenProgress },
  options: RenderPageOptions,
): Promise<RenderSession> {
  const policy = originPolicyOf({ url }, options);
  const refusedOrigin = await guardRequests({ context, budget, ...policy }, options);
  const page = await budget.run({ work: () => context.newPage() });
  const { target, response } = await navigate({ page, budget, url, refusedOrigin, ...policy }, options);
  const committed = { page, response, target };
  progress.committed = committed;
  await settlePage({ page, budget, signal, progress }, options);
  signal.throwIfAborted();
  return sessionOf({ context, budget, committed }, policy);
}

/** Open the session. When the work deadline cuts settling short on a page that committed navigation, the
 * session of that page is the fallback; before commit it is a failure. A caller cancel or the hard stop is
 * never a work deadline: it throws, so a cancel can never start fallback work. */
async function openOrFallBack(
  args: { context: RenderContext; budget: PageWorkBudget; signal: AbortSignal; url: string },
  options: RenderPageOptions,
): Promise<RenderSession> {
  const progress: OpenProgress = { phase: "dismiss" };
  try {
    return await openSession({ ...args, progress }, options);
  } catch (error) {
    const { committed } = progress;
    if (!(error instanceof PageWorkDeadline) || !committed) throw error;
    // A cancel that lands right after the deadline cannot start the fallback: budget.run refuses to start `consume` on an aborted signal.
    const session = sessionOf({ context: args.context, budget: args.budget, committed }, originPolicyOf(args, options));
    return { ...session, phaseTimedOut: progress.phase };
  }
}

/** The URL syntax boundary, and the rule that public rendering always runs behind a guarded router. */
function assertRenderable({ url, timeoutMs }: { url: string; timeoutMs: number }, options: RenderPageOptions): void {
  assertHttpUrl({ url });
  if (options.originPolicy === "public" && !options.router) throw new Error("Public rendering requires a guarded request router");
  assertSoftDeadline({ timeoutMs }, options);
}

/** A soft deadline at or past the hard limit leaves no fallback window: that is a caller bug, not a clamp. */
function assertSoftDeadline({ timeoutMs }: { timeoutMs: number }, { softDeadlineMs }: RenderPageOptions): void {
  if (softDeadlineMs === undefined) return;
  if (!(softDeadlineMs > 0 && softDeadlineMs < timeoutMs)) {
    throw new RangeError(`softDeadlineMs must be above 0 and below timeoutMs (${timeoutMs}), got ${softDeadlineMs}`);
  }
}

/** Open, guard, wait and consume ONE ephemeral page, always releasing the context.
 * No network-idle wait: SPAs and polling sites can stay busy forever. DNS decisions are not followed
 * by Chromium `continue()` in public mode: the router fetches on pinned vetted peers and fulfills
 * responses; a dead proxy at launch prevents unrouted protocols from escaping.
 * A fulfilled 3xx is never handed to Chromium: Playwright does not route its next hop. The router
 * aborts a main-frame redirect and records its target, so each explicit goto is vetted again.
 * @throws Browser errors, cancellation, PageWorkTimeout, or a refused origin/transport boundary.
 * @complexity Bounded page I/O plus the consumer; at most six explicit navigation hops. */
export async function renderPage<T>(
  { browser, url, consume }: { browser: RenderBrowser; url: string; consume: (session: RenderSession) => Promise<T> },
  options: RenderPageOptions = {},
): Promise<T> {
  const { timeoutMs = 30_000, signal: callerSignal, clock = REAL_CAPTURE_CLOCK } = options;
  assertRenderable({ url, timeoutMs }, options);
  // A native total timer remains firm even if the wall clock moves between budgeted steps.
  const deadline = clock.deadlineSignal(timeoutMs);
  const signal = callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline;
  try {
    return await consumeOnePage({ browser, url, consume, signal, timeoutMs, clock }, options);
  } catch (error) {
    if (deadline.aborted && !callerSignal?.aborted) throw new PageWorkTimeout({ timeoutMs });
    throw error;
  }
}

/** The context opened here is closed at once on abort and always released when the call ends. */
async function consumeOnePage<T>(
  { browser, url, consume, signal, timeoutMs, clock }: { browser: RenderBrowser; url: string; consume: (session: RenderSession) => Promise<T>; signal: AbortSignal; timeoutMs: number; clock: CaptureClock },
  options: RenderPageOptions,
): Promise<T> {
  const { softDeadlineMs } = options;
  const budget = new PageWorkBudget({ timeoutMs }, { signal, clock, ...(softDeadlineMs === undefined ? {} : { workDeadlineMs: softDeadlineMs }) });
  let context: RenderContext | undefined;
  let closing: Promise<void> | undefined;
  const closeContext = (): Promise<void> => {
    if (!context) return Promise.resolve();
    // Abort starts closing immediately; the finalizer shares that attempt and its result.
    return closing ??= context.close().catch(() => {});
  };
  const onAbort = () => { void closeContext(); };
  signal.throwIfAborted();
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    context = await openContext({ browser, budget, signal }, options);
    const session = await openOrFallBack({ context, budget, signal, url }, options);
    budget.endWorkPhase();
    return await budget.run({ work: () => consume(session) });
  } finally {
    signal.removeEventListener("abort", onAbort);
    budget.endWorkPhase();
    if (context) await budget.release({ close: closeContext });
  }
}
