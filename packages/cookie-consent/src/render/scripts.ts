import type { DeclaredScript } from '../contract.js';
import { allows, holdTrackerScripts, validateScripts } from '../contracts/scripts.js';
import { trackerHold, type TrackerOptions } from '../contracts/trackers.js';
import { DENIED } from '../contracts/policy.js';
const attribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const scriptTag = ({ src }: DeclaredScript) => `<script data-jini-declared-script src="${attribute(src)}" defer></script>`;
/** Ordinary delivery when consent is off. Validation never reads or transforms page HTML. */
export function renderScriptAssets({ scripts }: { scripts: readonly DeclaredScript[] }, options: TrackerOptions = {}): string {
  // A held tracker is never written, even with consent off.
  return validateScripts({ scripts }).scripts.filter(({ src }) => !trackerHold({ src }, options)).map(scriptTag).join('');
}

/** Automatic assets never depend on context, receipts or the optional browser lifecycle. */
export function declaredScriptDelivery({ scripts }: { scripts: readonly DeclaredScript[] }, options: TrackerOptions = {}) {
  let head = '';
  const conditional: DeclaredScript[] = [];
  for (const script of holdTrackerScripts({ scripts: validateScripts({ scripts }).scripts }, options)) {
    if (allows({ state: { allowed: DENIED }, consent: script.consent })) head += scriptTag(script);
    else conditional.push(script);
  }
  return { head, scripts: conditional };
}
