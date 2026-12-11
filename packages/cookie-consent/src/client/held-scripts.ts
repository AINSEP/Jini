import type { Category, ConsentState } from '../contract.js';
import { allows } from '../contracts/scripts.js';
import { liveScript as liveLegacyScript } from './dom.js';

interface HeldScript {
  placeholder: HTMLTemplateElement;
  original: HTMLScriptElement;
  categories: Category[];
  live?: HTMLScriptElement;
}

/** Only an affirmative choice for all purposes can run a known tracker, including in opt-out regions. */
function permitted({ entry, state }: { entry: HeldScript; state: ConsentState }): boolean {
  return state.status === 'set' && (state.action === 'accept' || state.action === 'save')
    && allows({ state, consent: entry.categories });
}

function readHeldScript(placeholder: HTMLTemplateElement): HeldScript[] {
  const original = placeholder.content.querySelector('script');
  const categories = placeholder.dataset.jiniHeldScript?.split(' ') as Category[] | undefined;
  return original && categories?.length ? [{ placeholder, original, categories }] : [];
}

/** A parser-created script inside a template cannot be relied on to execute when moved. */
function liveScript({ doc, original }: { doc: Document; original: HTMLScriptElement }): HTMLScriptElement {
  if (original.type === 'text/plain' && original.dataset.consentCategory) return liveLegacyScript(doc, original);
  const node = doc.createElement('script');
  for (const { name, value } of original.attributes) node.setAttribute(name, value);
  if (original.nonce) node.nonce = original.nonce;
  if (!original.hasAttribute('async')) node.async = false;
  node.text = original.text;
  return node;
}

/** Run eligible authored tags in document order and reload on withdrawal. */
export function heldScripts({ doc, reload }: { doc: Document; reload: () => void }, _optional = {}): (state: ConsentState) => void {
  const entries = [...doc.querySelectorAll<HTMLTemplateElement>('template[data-jini-held-script]')].flatMap(readHeldScript);
  let state: ConsentState;
  let loading = false;
  let withdrawn = false;
  function advance(): void {
    if (loading || withdrawn) return;
    for (const entry of entries) {
      if (entry.live || !permitted({ entry, state })) continue;
      loading = replaceHeldScript({ doc, entry, complete });
      if (loading) return;
    }
  }
  function complete(): void {
    loading = false;
    advance();
  }
  return next => {
    state = next;
    const revoked = entries.filter(entry => entry.live && !permitted({ entry, state }));
    if (withdrawn) return;
    if (revoked.length) {
      withdrawn = true;
      revoked.forEach(entry => entry.live?.remove());
      reload();
      return;
    }
    advance();
  };
}

/** Await external and module tags so a following inline initialization sees the loaded dependency. */
function replaceHeldScript({ doc, entry, complete }: { doc: Document; entry: HeldScript; complete: () => void }): boolean {
  const node = liveScript({ doc, original: entry.original });
  const wait = (node.hasAttribute('src') || node.type.toLowerCase() === 'module')
    && !(node.hasAttribute('nomodule') && 'noModule' in node);
  if (wait) {
    node.addEventListener('load', complete, { once: true });
    node.addEventListener('error', complete, { once: true });
  }
  entry.live = node;
  entry.placeholder.replaceWith(node);
  return wait;
}
