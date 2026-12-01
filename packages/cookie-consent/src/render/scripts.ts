import type { DeclaredScript } from '../contract.js';
import { allows, validateScripts } from '../contracts/scripts.js';
import { DENIED } from '../contracts/policy.js';
const attribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const scriptTag = ({ src }: DeclaredScript) => `<script data-jini-declared-script src="${attribute(src)}" defer></script>`;
/** Ordinary delivery when consent is off. Validation never reads or transforms page HTML. */
export function renderScriptAssets({ scripts }: { scripts: readonly DeclaredScript[] }, _optional = {}): string {
  return validateScripts({ scripts }).scripts.map(scriptTag).join('');
}

/** Automatic assets never depend on context, receipts or the optional browser lifecycle. */
export function declaredScriptDelivery({ scripts }: { scripts: readonly DeclaredScript[] }, _optional = {}) {
  let head = '';
  const conditional: DeclaredScript[] = [];
  for (const script of validateScripts({ scripts }).scripts) {
    if (allows({ state: { allowed: DENIED }, consent: script.consent })) head += scriptTag(script);
    else conditional.push(script);
  }
  return { head, scripts: conditional };
}
