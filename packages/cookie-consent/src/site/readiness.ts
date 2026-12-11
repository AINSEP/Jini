/** Admin-only declaration diagnostics. Sampled HTML is inspected, never converted or returned rewritten. */
import type { DeclaredScript } from '../contract.js';
import { consentCategoryRows } from '../contracts/policy.js';
import { validateScripts } from '../contracts/scripts.js';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import type { ConsentProblem } from '@jini-ai/core/contracts/site/core-consent-refusal';
import { resolveTrackerSource, type TrackerFinding, type TrackerHostPolicy } from './host-policy.js';
import { prepareConsentHtml } from './managed-html.js';

type Node = DefaultTreeAdapterMap['childNode'];
export interface ConsentWarning extends ConsentProblem { source?: string | null; tag?: string; attributes?: string[] }
export interface ConsentDeclarationEvidence {
  scripts: unknown;
  runtimeSlot: boolean;
  problems?: readonly (string | ConsentProblem)[];
  trackerPolicy?: TrackerHostPolicy | undefined;
}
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
  return { input, overflow };
}

/** Validate declarations and label gaps separately. No allowance simulation or page rewriting.
 * @complexity O(sample bytes + declarations), at most 1 MB and 200 returned diagnostic entries. */
export function consentDeclarationReadiness({ html, scripts, runtimeSlot, trackerPolicy, problems: evidenceProblems = [] }: { html: string } & ConsentDeclarationEvidence, _options = {}) {
  const { input, overflow } = limitDeclarations({ scripts, runtimeSlot });
  const checked = validateScripts({ scripts: input });
  const declarations: DeclaredScript[] = checked.scripts.map(script => {
    const src = sourceLabel({ value: script.src });
    if (src === null) throw new Error('Consent readiness has a declaration with no source');
    return { ...script, src };
  });
  const problems: ConsentProblem[] = [...evidenceProblems, ...checked.problems].map(problem => typeof problem === 'string' ? { code: 'INVALID_SCRIPT_DECLARATION', message: problem } : problem);
  const categories = consentCategoryRows({});
  if (Buffer.byteLength(html, 'utf8') > 1_000_000) return { declarations, trackers: [] as TrackerFinding[], warnings: [] as ConsentWarning[], categories, truncated: true,
    problems: [...problems, { code: 'PAGE_UNAVAILABLE', message: 'The page exceeds the 1 MB audit limit.' }] };
  const inventory = unmanagedWarnings({ html, available: LIMIT - declarations.length - (runtimeSlot ? 0 : 1) });
  if (!runtimeSlot) inventory.warnings.unshift({ code: 'MISSING_RUNTIME_SLOT', message: 'This full-document page or theme has no supported runtime loading slot. Review its authoring before moving this site.' });
  const truncated = inventory.truncated || overflow;
  if (truncated) problems.push({ code: 'INVENTORY_TRUNCATED', message: 'More than 200 diagnostic entries. Inspect a smaller page sample.' });
  const trackers = declarationTrackers({ html, scripts: checked.scripts, trackerPolicy, limit: Math.max(0, LIMIT - declarations.length - inventory.warnings.length) });
  return { declarations, trackers: trackers.findings, warnings: inventory.warnings, categories, problems, truncated: truncated || trackers.truncated };
}

/** Resolve findings separately from validation problems. Tracker findings never block readiness. */
function declarationTrackers({ html, scripts, trackerPolicy, limit }: {
  html: string; scripts: readonly DeclaredScript[]; trackerPolicy?: TrackerHostPolicy | undefined; limit: number;
}): { findings: TrackerFinding[]; truncated: boolean } {
  const trackers = prepareConsentHtml({ html, trackerPolicy }).trackers;
  const declared = scripts.flatMap(({ src }) => resolveTrackerSource({ src, trackerPolicy }) ?? []);
  const byHost = new Map([...trackers, ...declared].map(finding => [finding.host, finding]));
  return { findings: [...byHost.values()].slice(0, limit), truncated: byHost.size > limit };
}
