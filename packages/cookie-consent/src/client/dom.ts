/** @file DOM helpers for the browser client: cookies, storage purge, inert tags and the Jini banner binding.
 * The Jini banner is a client of the public API, exactly like an owner's own ("My own") banner. */
import { allows } from '../contracts/scripts.js';
import { OPEN_EVENT, OPTIONAL, type Choices, type ConsentAction, type ConsentState, type Flags, type JiniConsentApi, type Optional, type StoragePrefixes } from '../contract.js';

const SKIP: readonly string[] = ['type', 'data-src', 'data-type', 'data-consent-category'];
// Not <html>: the client sets html[data-consent-open] while the banner shows, and every click's closest() would hit it.
const OPENERS = ':not(html)[data-consent-open],a[href="#privacy-choices"]';

/** @complexity O(cookie header). Malformed escapes read as "no value", never throw. */
export function readCookie({ doc, name }: { doc: Document; name: string }, _optional: Record<string, never> = {}): string | null {
  const part = doc.cookie.split(/;\s*/).find(p => p.startsWith(name + '='));
  try { return part ? decodeURIComponent(part.slice(name.length + 1)) : null; } catch { return null; }
}

export function writeCookie({ doc, name, value, maxAgeS }: { doc: Document; name: string; value: string; maxAgeS: number }, { domain }: { domain?: string | undefined } = {}): void {
  const secure = doc.defaultView?.location.protocol === 'https:' ? '; Secure' : '';
  doc.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${Math.floor(maxAgeS)}; SameSite=Lax${secure}` + (domain ? '; Domain=' + domain : '');
}

/** Vendors set cookies on the registrable domain, so expire on the host and each parent domain. */
function expireEverywhere(doc: Document, name: string): void {
  const parts = (doc.defaultView?.location.hostname ?? '').split('.');
  const expired = `${name}=; Path=/; Max-Age=0`;
  doc.cookie = expired;
  for (let i = 0; i < parts.length - 1; i++) doc.cookie = `${expired}; Domain=.${parts.slice(i).join('.')}`;
}

/** Expire prefixed cookies and local-storage keys; storage access can throw in sandboxes. Delete only the caller's storage
 * prefixes; blocked localStorage is tolerated. This is also the `purge` handed to adapters (`PurgeStorage`).
 * @example purgeStorage({ doc: document, storage: { cookies: ['vendor_'], local: ['vendor_'] } })
 * @complexity O(cookies + local keys), O(keys) temporary space; no new identity or network. */
export function purgeStorage({ doc, storage }: { doc: Document; storage?: StoragePrefixes | undefined }, _optional = {}): void {
  if (!storage) return;
  for (const part of doc.cookie.split(/;\s*/)) {
    const name = part.split('=')[0]!;
    if (storage.cookies?.some(p => name.startsWith(p))) expireEverywhere(doc, name);
  }
  try {
    const local = doc.defaultView!.localStorage;
    for (const key of Object.keys(local)) if (storage.local?.some(p => key.startsWith(p))) local.removeItem(key);
  } catch { /* no storage: nothing to purge */ }
}

// Resource templates are owned by the CMS gate; consume its output rather than re-encoding subtrees.
// Follow-up (P4): delete the cms runtime once the consumer inserts this client.
/** Allowed inert tags become live, in authored order (async=false). Unknown labels stay inert.
 * @complexity O(inert tags). */
export function activateInert({ doc, allowed, ran }: { doc: Document; allowed: Choices; ran: Set<Optional> }, _optional: Record<string, never> = {}): void {
  // One category guard handles legacy tags and CMS templates, including unlabelled resources.
  doc.querySelectorAll<HTMLElement>('script[type="text/plain"],iframe[data-src],template[data-jini-consent-resource]').forEach(node => {
    const content = (node as HTMLTemplateElement).content;
    // A regional default is not a visitor decision for a pasted resource.
    if (content && doc.documentElement.dataset.consent === 'pending') return;
    const categories = (content ? node.dataset.category?.split(' ') : [node.dataset.consentCategory]) as Optional[] | undefined;
    if (!categories?.every(c => OPTIONAL.includes(c) && allowed[c])) return;
    categories.forEach(c => ran.add(c));
    if (node.tagName === 'IFRAME') {
      (node as HTMLIFrameElement).src = node.dataset.src!;
      node.removeAttribute('data-src');
    } else {
      // Moving the fragment consumes the wrapper once and preserves the gate's markup and position.
      node.replaceWith(content ?? liveScript(doc, node as HTMLScriptElement));
    }
  });
}

function liveScript(doc: Document, inert: HTMLScriptElement): HTMLScriptElement {
  const s = doc.createElement('script');
  for (const { name, value } of inert.attributes) if (!SKIP.includes(name)) s.setAttribute(name, value);
  if (inert.nonce) s.nonce = inert.nonce;              // owner-set CSPs keep working
  if (inert.dataset.type) s.type = inert.dataset.type;
  if (inert.dataset.src) s.src = inert.dataset.src; else s.text = inert.text;
  s.async = false;
  return s;
}

/** Footer links and the reopen button work for every banner mode, including "My own". */
export function installOpeners({ api, doc }: { api: JiniConsentApi; doc: Document }, _optional: Record<string, never> = {}): void {
  doc.addEventListener('click', event => {
    if (!(event.target as Element).closest?.(OPENERS)) return;
    event.preventDefault();
    api.open();
  });
}

function readPicked(root: HTMLElement): Partial<Flags> {
  const picked: Partial<Flags> = {};
  for (const c of OPTIONAL) {
    const box = root.querySelector<HTMLInputElement>(`input[name="${c}"]`);
    if (box) picked[c] = box.checked;
  }
  return picked;
}

function syncInputs(root: HTMLElement, s: ConsentState): void {
  for (const c of OPTIONAL) {
    const box = root.querySelector<HTMLInputElement>(`input[name="${c}"]`);
    if (!box) continue;
    box.checked = s.choices[c];
    box.disabled = s.gpc && c !== 'functional';        // GPC-clamped categories cannot be ticked
  }
}

/** A durable grant that is still waiting for its receipt keeps the banner open with its alert. */
export const waiting = ({ state }: { state: ConsentState }, _optional: Record<string, never> = {}) => OPTIONAL.some(c => state.choices[c] && !state.allowed[c]);

// A click need not focus its target. The delegated opener dispatches the
// open event synchronously during bubbling, even across separate bundles.
function trackBannerOpener(doc: Document, signal: AbortSignal): () => Element | null {
  let activation: MouseEvent | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  doc.addEventListener('click', event => {
    if (!(event.target as Element | null)?.closest?.(OPENERS)) return;
    activation = event;
    clearTimeout(timer);
    timer = setTimeout(() => { activation = undefined; }, 0);
  }, { capture: true, signal });
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    activation = undefined;
  }, { once: true });
  return () => activation?.eventPhase
    ? (activation.target as Element).closest<HTMLElement>(OPENERS)
    : doc.activeElement;
}

/** Wire #jini-consent (renderBanner's markup) to the public API. @complexity O(1) per click. */
export function bindBanner({ api, doc }: { api: JiniConsentApi; doc: Document }): (() => void) | undefined {
  const root = doc.getElementById('jini-consent');
  if (!root) return;
  const alert = root.querySelector<HTMLElement>('[data-consent-error]');
  let opener: HTMLElement | undefined;
  const show = (open: boolean) => {
    // This dialog is non-modal. Leave focus alone if the visitor has already moved away.
    const returnFocus = !open && root.contains(doc.activeElement);
    root.hidden = !open;
    api.setOpen({ open });
    if (returnFocus) opener?.focus();
    if (!open) opener = undefined;
  };
  const settle = (s: ConsentState) => {
    if (alert) alert.hidden = !waiting({ state: s });
    if (!waiting({ state: s })) show(false);
  };
  const binding = new (doc.defaultView?.AbortController ?? AbortController)();
  const { signal } = binding;
  root.addEventListener('click', event => {
    const action = (event.target as Element).closest?.<HTMLElement>('[data-consent-action]')?.dataset.consentAction;
    if (!action) return;
    event.preventDefault();
    void api.set({ action: action as ConsentAction }, { choices: readPicked(root) }).then(state => {
      if (!signal.aborted) settle(state);
    });
  }, { signal });
  root.addEventListener('keydown', event => { if (event.key === 'Escape' && api.get().status === 'set') show(false); }, { signal });
  const currentOpener = trackBannerOpener(doc, signal);
  doc.addEventListener(OPEN_EVENT, () => {
    const trigger = currentOpener();
    if (trigger && !root.contains(trigger) && 'focus' in trigger) opener = trigger as HTMLElement;
    syncInputs(root, api.get());
    show(true);
    root.querySelector('button')?.focus();
  }, { signal });
  const unsubscribe = api.subscribe({ listener: s => { syncInputs(root, s); if (alert && !alert.hidden && !waiting({ state: s })) settle(s); } });
  syncInputs(root, api.get());
  show(api.get().status === 'pending');
  return () => { binding.abort(); unsubscribe(); };
}

/** Declared frame purposes share the script permission check. Withdrawal unloads first, then reloads.
 * Only renderer-owned declarations are consumed; arbitrary authored frames are untouched.
 * @complexity O(frames × declared purposes) per consent update; no polling or server reads. */
export function declaredFrames({ doc, reload }: { doc: Document; reload: () => void }, _optional = {}): (state: ConsentState) => void {
  const entries = [...doc.querySelectorAll<HTMLIFrameElement>('iframe[data-src][data-jini-consent]')]
    .map(node => ({ node, consent: frameConsent(node), started: false }));
  let withdrawn = false;
  return state => {
    if (withdrawn) return;
    const revoked = entries.filter(entry => entry.started && !allows({ state, consent: entry.consent }));
    if (revoked.length) {
      withdrawn = true;
      revoked.forEach(entry => entry.node.removeAttribute('src'));
      // The remote document may already have executed scripts; removing the frame is not full cleanup.
      reload();
      return;
    }
    entries.forEach(entry => {
      if (entry.started || !allows({ state, consent: entry.consent })) return;
      entry.started = true;
      entry.node.setAttribute('src', entry.node.dataset.src!);
    });
  };
}

/** Malformed purpose data fails closed through the same unknown-purpose check. */
function frameConsent(node: HTMLIFrameElement): readonly import('../contract.js').Category[] {
  try {
    const consent = JSON.parse(node.dataset.jiniConsent!);
    if (Array.isArray(consent)) return consent;
  } catch { /* Invalid declarations stay inert. */ }
  return ['invalid' as import('../contract.js').Category];
}
