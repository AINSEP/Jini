/** @file Browser runtime (dist/client.min.js). It owns the cookie, the adapter lifecycle, inert tags and
 * receipts. Denial is applied before any network; a durable grant runs only once its receipt exists; a
 * response never sets a cookie, so a slow Accept can't overwrite a newer Reject. No polling, and no reload
 * unless something already ran that cannot be stopped (a raw inert script, or an adapter that can't revoke). */
import { ADAPTER_KIND, CONFIG_ID, CONSENT_COOKIE, OPEN_EVENT, OPTIONAL, READY_EVENT, REGION_COOKIE, STATE_EVENT,
  type AdapterContribution, type ClientConfig, type ConsentAction, type ConsentAdapter, type ConsentState, type Contribution,
  type Evidence, type Flags, type JiniConsentApi, type LazyAdapter, type Optional, type PageConfig, type PluginRegistry,
  type RawContribution, type Revoker, type StoragePrefixes, type StoredChoice } from '../contract.js';
import { choicesFor, DAY_MS, effective, parseStored, RECEIPT_ID, regionFrom } from '../contracts/policy.js';
import { allows } from '../contracts/scripts.js';
import { ADAPTER_SLOT, createPluginRegistry } from '../contracts/plugins.js';
import { activateInert, installOpeners, purgeStorage, readCookie, waiting, writeCookie } from './dom.js';

export interface ClientPorts {
  doc: Document; fetch: typeof fetch; now: () => number; gpc: () => boolean; reload: () => void;
  importModule: (src: string) => Promise<{ default: ConsentAdapter }>;
}
export interface ClientOptions { plugins?: PluginRegistry; evidence?: Evidence | undefined }
type Run = { ctl: AbortController; result: Promise<Revoker | null> };
type Slot = { entry: AdapterContribution; generation: number; adapter?: ConsentAdapter | undefined; run?: Run | undefined };
function within(p: Promise<unknown>, ms: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>(resolve => { timer = setTimeout(resolve, ms); });
  return Promise.race([p, deadline]).finally(() => clearTimeout(timer));
}
function readConsentJson(response: Promise<Response>): Promise<unknown> {
  return response.then(res => res.ok ? res.json() : null).catch(() => null);
}
const quiet = (fn: () => void) => { try { fn(); } catch { /* a broken plugin or listener never blocks consent */ } };
const durableEvidence = (evidence?: Evidence) => evidence?.mode === 'durable' ? evidence : null;

/** @example createCookieConsent({ config, ports: browserPorts({ win: window }) }, { evidence: { mode: 'local' } }) */
export function createCookieConsent({ config, ports }: { config: ClientConfig; ports: ClientPorts }, options: ClientOptions = {}): JiniConsentApi {
  const { doc } = ports;
  const plugins = options.plugins ?? createPluginRegistry({}, { slots: [ADAPTER_SLOT] });
  const durable = durableEvidence(options.evidence);
  const slots = new Map<string, Slot>();
  const listeners = new Set<(s: ConsentState) => void>();
  const ran = new Set<Optional>();                                    // categories whose raw inert tags executed
  const anonymous = config.banner === 'off';
  const maxAgeMs = (config.maxAgeDays ?? 180) * DAY_MS;
  const region = regionFrom({ configured: config.regionMode, hint: anonymous ? null : readCookie({ doc, name: REGION_COOKIE }) });
  const fromCookie = () => anonymous ? null : parseStored({ raw: readCookie({ doc, name: CONSENT_COOKIE }) });
  let stored = fromCookie();
  let cookiePersisted = true;
  let state = compute();

  function compute(): ConsentState {
    return effective({ stored, policy: config.policy, region, gpc: ports.gpc(), nowMs: ports.now() }, { maxAgeMs, durable: !!durable, anonymous });
  }
  function persist(): void {
    const value = JSON.stringify(stored);
    writeCookie({ doc, name: CONSENT_COOKIE, value, maxAgeS: maxAgeMs / 1000 }, { domain: config.cookieDomain });
    cookiePersisted = readCookie({ doc, name: CONSENT_COOKIE }) === value;
  }

  /** Off-mode adapters load for identity cleanup even at none; only permitted levels grant.
   * Abort is checked after the import and handed to grant(), so a withdrawal during either wait wins. */
  function start(slot: Slot): void {
    slot.generation++;
    const ctl = new AbortController();
    const load = Promise.resolve(slot.adapter ?? ports.importModule((slot.entry as LazyAdapter).src).then(m => (slot.adapter = m.default)));
    const result = load.then(adapter => {
      quiet(() => adapter.onState?.({ state, purge: purgeStorage }));
      if (ctl.signal.aborted || anonymous && state.analyticsLevel === 'none') return null;                              // withdrawn first: nothing ran
      return Promise.resolve().then(() => adapter.grant({ config: slot.entry.config ?? adapter.config, state, signal: ctl.signal, purge: purgeStorage }))
        .then((r = {}) => r, () => ({}));                            // a grant that threw may have run code
    }, () => null);                                                     // import failed: nothing ran
    slot.run = { ctl, result };
  }
  /** Detached from set(): a hung import can never delay a withdrawal. Resolves true when a reload is needed.
   * A newer grant owns its storage even if this revoke finishes after another withdrawal. */
  async function stop(slot: Slot): Promise<boolean> {
    const run = slot.run!;
    const generation = slot.generation;
    slot.run = undefined;
    run.ctl.abort();
    const revoker = await run.result;
    if (!revoker) return false;
    const clean = await Promise.resolve().then(() => revoker.revoke?.()).catch(() => false);
    if (!anonymous && slot.generation === generation) purgeStorage({ doc, storage: slot.adapter?.storage ?? slot.entry.storage });
    return !clean;
  }
  function reconcile(next: ConsentState): void {
    const stops: Promise<boolean>[] = [];
    for (const slot of slots.values()) {
      const allowed = anonymous ? next.analyticsLevel === 'anonymous' : next.allowed[slot.entry.category];
      if (allowed && !slot.run) start(slot);
      if (!allowed && slot.run) stops.push(stop(slot));
      quiet(() => slot.adapter?.onState?.({ state: next, purge: purgeStorage }));
    }
    // Raw tags cannot promise anonymous behavior; only declared adapters can.
    if (!anonymous) activateInert({ doc, allowed: next.allowed, ran });
    const rawRevoked = OPTIONAL.some(c => ran.has(c) && !next.allowed[c]);
    void Promise.all(stops).then(dirty => { if (rawRevoked || dirty.includes(true)) ports.reload(); });
  }
  function apply(): ConsentState {
    const next = (state = compute());
    const html = doc.documentElement;
    html.dataset.consent = next.status;
    html.dataset.consentRegion = next.region;
    html.toggleAttribute('data-consent-gpc', next.gpc);
    reconcile(next);                                                    // stops start before any listener runs
    listeners.forEach(fn => quiet(() => fn(next)));
    doc.dispatchEvent(new CustomEvent(STATE_EVENT, { detail: next }));
    return next;
  }

  async function confirm(choice: StoredChoice, previousId?: string): Promise<void> {
    if (!durable) return;
    const body = JSON.stringify({ policy: choice.p, choices: choice.c, action: choice.a, gpc: ports.gpc(), previousId });
    const out = await readConsentJson(ports.fetch(durable.endpoint, { method: 'POST', credentials: 'same-origin', keepalive: true,
      headers: { 'content-type': 'application/json' }, body })) as { id?: unknown } | null;
    // Superseded in this tab, or another tab wrote a newer choice (adopt it): the late receipt is ignored.
    if (stored !== choice || adopt()) return;
    if (typeof out?.id !== 'string' || !RECEIPT_ID.test(out.id)) return; // failed: q stays, retried at the next boot
    // Keep the choice intact, replacing its pending marker with the confirmed receipt.
    stored = { ...choice, r: out.id };
    delete stored.q;
    persist();
    apply();                                                            // the receipt is what lets durable grants run
  }

  async function set({ action }: { action: ConsentAction }, { choices: picked = {} }: { choices?: Partial<Flags> } = {}): Promise<ConsentState> {
    if (anonymous) return apply();
    const previousId = stored?.r;
    stored = { v: 1, p: config.policy, c: choicesFor({ action, picked }), t: ports.now(), a: action, ...(durable ? { q: 1 as const } : {}) };
    persist();
    const now = apply();                                                // denial is live here, before any network
    const sent = confirm(stored, previousId);
    if (durable && waiting({ state: now })) await within(sent, durable.waitMs ?? 1500);
    return state;
  }

  function addSlot(entry: AdapterContribution): void {
    if (anonymous && (!entry.supportsAnonymous || entry.category !== 'analytics')) return;
    const slot: Slot = { entry, generation: 0, adapter: typeof (entry as ConsentAdapter).grant === 'function' ? entry as ConsentAdapter : undefined };
    slots.set(entry.id, slot);
    if (anonymous || state.allowed[entry.category]) start(slot);
    else purgeStorage({ doc, storage: entry.storage });                     // leftovers of an expired or withdrawn choice
    quiet(() => slot.adapter?.onState?.({ state, purge: purgeStorage }));                    // lazy adapters get state once loaded
  }
  function syncSlots(items: readonly Contribution[]): void {
    const ids = new Set(items.map(i => i.id));
    for (const [id, slot] of slots) {
      if (ids.has(id)) continue;
      slots.delete(id);
      if (slot.run) void stop(slot).then(dirty => { if (dirty) ports.reload(); });
    }
    for (const item of items as readonly AdapterContribution[]) if (!slots.has(item.id)) addSlot(item);
  }
  /** Another tab chose: adopt its cookie exactly as a page load would. Page-visible events only, no polling.
   * Returns true when the cookie held a different choice. */
  function adopt(): boolean {
    const latest = fromCookie();
    // A refused cookie write leaves only this tab's choice; absence cannot supersede it.
    if (!latest && !cookiePersisted) return false;
    if ((['t', 'a', 'r'] as const).every(key => latest?.[key] === stored?.[key])) return false;
    stored = latest;
    apply();
    return true;
  }

  const api: JiniConsentApi = {
    contract: 1, plugins, set,
    get: () => state,
    allows: ({ consent }) => allows({ state, consent }),
    subscribe: ({ listener }) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    open: () => { doc.dispatchEvent(new CustomEvent(OPEN_EVENT)); },
    setOpen: ({ open }) => { doc.documentElement.toggleAttribute('data-consent-open', open); },
  };
  plugins.subscribe({ kind: ADAPTER_KIND, listener: syncSlots });
  syncSlots(plugins.list({ kind: ADAPTER_KIND }));                     // registered before this client existed
  config.plugins?.forEach(item => plugins.registerPlugin(item, { source: 'page' }));
  apply();
  doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'visible') adopt(); });
  doc.defaultView?.addEventListener('pageshow', adopt);
  if (stored?.q && stored.p === config.policy) void confirm(stored);   // durable retry of an earlier failed receipt
  return api;
}

export function browserPorts({ win }: { win: Window & typeof globalThis }, _optional: Record<string, never> = {}): ClientPorts {
  return {
    doc: win.document, fetch: win.fetch.bind(win), now: Date.now, reload: () => win.location.reload(),
    gpc: () => (win.navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true || win.navigator.doNotTrack === '1',
    importModule: src => import(/* @vite-ignore */ src) as Promise<{ default: ConsentAdapter }>,
  };
}

export interface BootOptions {
  ports?: ClientPorts;
  /** Optional ESM-host banner binding; the shipped browser core leaves UI bindings to extensions.min.js. */
  bindBanner?: ((required: { api: JiniConsentApi; doc: Document }) => void) | undefined;
}

export function readPage({ doc }: { doc: Document }, _optional: Record<string, never> = {}): PageConfig | null {
  try { return JSON.parse(doc.getElementById(CONFIG_ID)?.textContent ?? '') as PageConfig; } catch { return null; }
}

/** Reads #jini-consent-config, installs window.jiniConsent, drains and replaces the pre-boot queue.
 * A missing or broken config installs nothing, so nothing optional can run (fail closed). */
export function boot({ win = window }: { win?: Window & typeof globalThis } = {}, { ports = browserPorts({ win }), bindBanner }: BootOptions = {}): JiniConsentApi | undefined {
  if (win.jiniConsent) return win.jiniConsent;
  const doc = win.document;
  const page = readPage({ doc });
  if (!page) return undefined;
  return installPage(win, page, ports, bindBanner);
}

function installPage(win: Window & typeof globalThis, page: PageConfig, ports: ClientPorts, bindBanner: BootOptions['bindBanner']): JiniConsentApi {
  // The parsed page already satisfies ClientConfig; avoid copying it just to omit evidence.
  const doc = win.document;
  const api = createCookieConsent({ config: page, ports }, { evidence: page.evidence });
  // Before boot the queue is a plain array; an already-replaced queue object has nothing left to drain.
  const queued = Array.isArray(win.jiniConsentQueue) ? (win.jiniConsentQueue as RawContribution[]) : [];
  win.jiniConsent = api;
  win.jiniConsentQueue = { push: (...items) => items.forEach(item => api.plugins.registerPlugin(item, { source: 'queue' })) };
  win.jiniConsentQueue.push(...queued);
  installOpeners({ api, doc });
  if (page.banner === 'jini') bindBanner?.({ api, doc });
  doc.dispatchEvent(new CustomEvent(READY_EVENT, { detail: api }));
  return api;
}
/** One fresh published-context read before cookie access. Shared cached HTML contains no visitor state.
 * Missing/disabled config and failed context install nothing; no polling or storage reads. */
export async function bootWithContext({ win }: { win: Window & typeof globalThis }, options: BootOptions = {}): Promise<JiniConsentApi | undefined> {
  if (win.jiniConsent) return win.jiniConsent;
  const page = readPage({ doc: win.document });
  if (!page || page.banner === 'off') return undefined;
  const ports = options.ports ?? browserPorts({ win });
  if (!page.context) return installPage(win, page, ports, options.bindBanner);
  try {
    const context = await readConsentJson(ports.fetch(page.context, { credentials: 'same-origin', cache: 'no-store' }));
    return win.jiniConsent ?? installPageWithContext(win, page, context, ports, options.bindBanner);
  } catch { return undefined; }
}

function installPageWithContext(win: Window & typeof globalThis, page: PageConfig, context: unknown, ports: ClientPorts, bindBanner: BootOptions['bindBanner']): JiniConsentApi | undefined {
  if (!validContext(context)) return undefined;
  // Cached copy/CSS must describe the policy being accepted; revalidation fetches the current document.
  if (context.policy !== page.policy) { reloadStalePage({ win, policy: page.policy, reload: ports.reload }); return undefined; }
  return installPage(win, { ...page, regionMode: context.regionMode }, ports, bindBanner);
}

/** A shared cache can return the same stale page after reload. Persist the guard before navigating;
 * blocked session storage leaves optional code withheld instead of risking a reload loop. O(1). */
function reloadStalePage({ win, policy, reload }: { win: Window; policy: string; reload: () => void }): void {
  try {
    const key = `jini-consent-reload:${policy}`;
    if (win.sessionStorage.getItem(key)) return;
    win.sessionStorage.setItem(key, '1');
    reload();
  } catch { /* Storage unavailable: keep this stale policy inert. */ }
}

function validContext(value: unknown): value is { enabled: true; policy: string; regionMode: 'auto' | 'opt-in' | 'opt-out' } {
  const context = value as { enabled?: unknown; policy?: unknown; regionMode?: unknown } | null;
  return context?.enabled === true && typeof context.policy === 'string' && ['auto', 'opt-in', 'opt-out'].includes(String(context.regionMode));
}

export { bindBanner, installOpeners } from './dom.js';
