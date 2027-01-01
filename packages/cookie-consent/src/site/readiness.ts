/** Admin-only declaration diagnostics. Sampled HTML is inspected, never converted or returned rewritten.
 * Holding pasted tracker tags is a separate helper the host calls itself (`hold-trackers.ts`). */
import type { BannerMode, DeclaredScript } from '../contract.js';
import { consentCategoryRows } from '../contracts/policy.js';
import { scriptsDeliveredWhenConsentOff, validateScripts } from '../contracts/scripts.js';
import { resolveTracker, type TrackerOptions, type HostChoices } from '../contracts/trackers.js';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import type { ConsentProblem } from '@jini-ai/core/contracts/site/core-consent-refusal';
import { PRIVACY_CONTACT_PLACEHOLDER } from './config.js';

type Node = DefaultTreeAdapterMap['childNode'];
export interface ConsentWarning extends ConsentProblem { source?: string | null; tag?: string; attributes?: string[]; host?: string }
export interface ConsentDeclarationEvidence { scripts: unknown; runtimeSlot: boolean; problems?: readonly (string | ConsentProblem)[] }
type ConsentDeclarationPolicy = { trackers?: TrackerOptions["trackers"]; bannerMode?: BannerMode; heldWhenConsentOff?: boolean | undefined; hostChoices?: HostChoices | undefined };
const LIMIT = 200;

/** Diagnostics never disclose URL credentials, query values, fragments or inline code. */
function sourceLabel({ value }: { value: string | undefined }, _optional = {}): string | null {
  if (!value) return null;
  try { const url = new URL(value, 'https://site.invalid'); return `${url.origin === 'https://site.invalid' ? '' : url.origin}${url.pathname}`.slice(0, 500); }
  catch { return '[invalid resource URL]'; }
}

function executableScript({ node, attrs }: { node: DefaultTreeAdapterMap['element']; attrs: Map<string, string> }, _optional = {}): boolean {
  if (node.tagName !== 'script' || attrs.has('data-jini-declared-script')) return false;
  if (/^\/_consent\/(?:client-[\w-]+\.min\.js|extensions\.min\.js|load\.js)$/.test(attrs.get('src') ?? '')) return false;
  return ['', 'module', 'text/javascript', 'application/javascript'].includes((attrs.get('type') ?? '').toLowerCase());
}

function unmanaged(node: DefaultTreeAdapterMap['element']): ConsentWarning | null {
  const attrs = new Map(node.attrs.map(attr => [attr.name, attr.value]));
  const handlers = node.attrs.filter(attr => /^on[a-z]+$/i.test(attr.name)).map(attr => attr.name);
  const resource = liveEmbeddedSource({ tag: node.tagName, attrs });
  if (!executableScript({ node, attrs }) && handlers.length === 0 && resource === undefined) return null;
  return { code: 'UNMANAGED_CONTENT', message: 'Executable page content is outside declared-script consent. Review its authoring before moving this site.',
    tag: node.tagName, source: sourceLabel({ value: resource ?? attrs.get('src') }), ...(handlers.length ? { attributes: handlers } : {}) };
}

function liveEmbeddedSource({ tag, attrs }: { tag: string; attrs: Map<string, string> }, _optional = {}): string | undefined {
  if (tag === 'object') return attrs.get('data');
  return ['iframe', 'embed'].includes(tag) ? attrs.get('src') : undefined;
}

/** Templates are inert authored content, not a promise that their future descendants are controlled. */
function unmanagedWarnings({ html, available }: { html: string; available: number }, _optional = {}): { warnings: ConsentWarning[]; truncated: boolean } {
  const nodes: Node[] = [...parse(html).childNodes];
  const warnings: ConsentWarning[] = [];
  while (nodes.length) {
    // The length guard and this locally owned dense stack guarantee a node.
    const node = nodes.pop()!;
    if (!('tagName' in node)) continue;
    const warning = unmanaged(node);
    if (warning) {
      if (warnings.length === available) return { warnings, truncated: true };
      warnings.push(warning);
    }
    if (node.tagName !== 'template') nodes.push(...node.childNodes);
  }
  return { warnings, truncated: false };
}

function limitDeclarations({ scripts, runtimeSlot }: Pick<ConsentDeclarationEvidence, 'scripts' | 'runtimeSlot'>, _optional = {}) {
  const declarationLimit = runtimeSlot ? LIMIT : LIMIT - 1;
  const overflow = Array.isArray(scripts) && scripts.length > declarationLimit;
  const input = Array.isArray(scripts) ? scripts.slice(0, declarationLimit) : scripts;
  return { input, overflow, declarationLimit };
}

function heldScriptWarning({ src, consent }: DeclaredScript, _optional = {}): ConsentWarning {
  const categories = consent?.join(', ');
  const label = categories ? `${categories} script` : 'Script with an empty consent category list';
  return { code: 'CONSENT_OFF_SCRIPT_HELD', source: src,
    message: `${label} is held because the consent banner is off. Turn the banner on, mark the script necessary only if it is essential, or set heldWhenConsentOff: false to deliver it without consent.` };
}

/** A paused tracker has its own code so the host can offer Keep. A removed one is already decided. */
function heldWarning(script: DeclaredScript, options: TrackerOptions): ConsentWarning | null {
  const hold = resolveTracker(script, options);
  if (!hold?.listed && !hold?.explicit) return heldScriptWarning(script);
  if (hold.decision === 'remove') return null;
  return { code: 'KNOWN_TRACKER_PAUSED', source: script.src, host: hold.tracker.host,
    message: 'Tracking is paused until you choose Keep or turn the banner on.' };
}

function declaredSource(script: DeclaredScript): string {
  const src = sourceLabel({ value: script.src });
  if (src === null) throw new Error('Consent readiness has a declaration with no source');
  return src;
}

function declarationInventory({ scripts, available, bannerMode, heldWhenConsentOff, hostChoices, trackers }: {
  scripts: readonly DeclaredScript[]; available: number;
} & ConsentDeclarationPolicy, _optional = {}) {
  const delivered = bannerMode === 'off' ? new Set(scriptsDeliveredWhenConsentOff({ scripts, config: { heldWhenConsentOff, hostChoices } }, { trackers })) : undefined;
  const declarations: DeclaredScript[] = [];
  const warnings: ConsentWarning[] = [];
  for (const script of scripts) {
    const warning = delivered?.has(script) === false ? heldWarning(script, { choices: hostChoices, trackers }) : null;
    const entries = warning ? 2 : 1;
    if (entries > available) break;
    available -= entries;
    const src = declaredSource(script);
    const declaration = { ...script, src };
    declarations.push(declaration);
    if (warning) warnings.push({ ...warning, source: src });
  }
  return { declarations, warnings, available, truncated: declarations.length < scripts.length };
}

/** A warning, never a blocker: the owner's published policy still asks for something to be filled in.
 * @param required The rendered privacy page and its local path. */
export function privacyPlaceholderWarnings({ html, path }: { html: string; path: string }, _optional = {}): ConsentWarning[] {
  if (!html.includes(PRIVACY_CONTACT_PLACEHOLDER)) return [];
  return [{ code: 'PRIVACY_PAGE_PLACEHOLDER', source: path,
    message: `The published privacy page still says "${PRIVACY_CONTACT_PLACEHOLDER}". Edit that page and put your contact email there.` }];
}

/** Validate declarations and label gaps separately. No allowance simulation or page rewriting.
 * @complexity O(sample bytes + declarations), at most 1 MB and 200 returned diagnostic entries. */
export function consentDeclarationReadiness({ html, scripts, runtimeSlot, problems: evidenceProblems = [], ...policy }: {
  html: string;
} & ConsentDeclarationEvidence & ConsentDeclarationPolicy, _options = {}) {
  const { input, overflow, declarationLimit } = limitDeclarations({ scripts, runtimeSlot });
  const checked = validateScripts({ scripts: input });
  const declared = declarationInventory({ scripts: checked.scripts, available: declarationLimit, ...policy });
  const problems: ConsentProblem[] = [...evidenceProblems, ...checked.problems].map(problem => typeof problem === 'string' ? { code: 'INVALID_SCRIPT_DECLARATION', message: problem } : problem);
  const categories = consentCategoryRows({});
  if (Buffer.byteLength(html, 'utf8') > 1_000_000) return { declarations: declared.declarations, warnings: declared.warnings, categories, truncated: true,
    problems: [...problems, { code: 'PAGE_UNAVAILABLE', message: 'The page exceeds the 1 MB audit limit.' }] };
  const inventory = unmanagedWarnings({ html, available: declared.available });
  if (!runtimeSlot) inventory.warnings.unshift({ code: 'MISSING_RUNTIME_SLOT', message: 'This full-document page or theme has no supported runtime loading slot. Review its authoring before moving this site.' });
  const truncated = inventory.truncated || overflow || declared.truncated;
  if (truncated) problems.push({ code: 'INVENTORY_TRUNCATED', message: 'More than 200 diagnostic entries. Inspect a smaller page sample.' });
  return { declarations: declared.declarations, warnings: [...inventory.warnings, ...declared.warnings], categories, problems, truncated };
}
