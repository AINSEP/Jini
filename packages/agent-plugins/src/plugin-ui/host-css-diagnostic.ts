/**
 * @file Dev-only diagnostic for host CSS text: finds unlayered rules that reach into plugin UI.
 *
 * Plugin UI assumes the host's element rules live in `@layer host-base`. A bare element rule
 * (`button { … }`) or a rule keyed on the plugin's own `.jini-*` classes outside any layer competes
 * with plugin styles directly, which is the drift this pure check reports. It reads text only: no
 * DOM, no logging, no mutation. Call it from a dev tool or a test, never on the request path.
 */
import { splitCssRules, splitSelectorList, type CssRule } from '../core/plugin-ui/css-rules.js';

/** `element`: a rule on a bare element selector. `jini-class`: a rule on a `.jini-*` class. */
export type HostCssFindingKind = 'element' | 'jini-class';

export interface HostCssFinding {
  readonly selector: string;
  readonly kind: HostCssFindingKind;
}

const groupingAtRules: ReadonlySet<string> = new Set(['@media', '@supports', '@container', '@starting-style', '@scope']);
const elementType = /^[a-zA-Z][a-zA-Z0-9-]*/;

function atName(prelude: string): string | undefined {
  return /^@[\w-]+/.exec(prelude)?.[0].toLowerCase();
}

/** Drop quoted values before scanning attribute blocks and escaped class names. */
function withoutAttributesAndStrings(selector: string): string {
  const unquoted = selector.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\\./g, '');
  return unquoted.replace(/\[[^\]]*\]/g, '');
}

/** The last compound selector, which is the element a rule actually styles. */
function subjectCompound(selector: string): string {
  let depth = 0;
  let start = 0;
  for (let index = 0; index < selector.length; index++) {
    const char = selector[index]!;
    if (char === '(') depth++;
    else if (char === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && /[\s>+~]/.test(char)) start = index + 1;
  }
  return selector.slice(start).trim();
}

function findingKind(selector: string): HostCssFindingKind | undefined {
  const cleaned = withoutAttributesAndStrings(selector);
  if (/\.jini-[\w-]/.test(cleaned)) return 'jini-class';
  return elementType.test(subjectCompound(cleaned)) ? 'element' : undefined;
}

function record(findings: HostCssFinding[], seen: Set<string>, selector: string): void {
  const trimmed = selector.trim();
  const kind = trimmed ? findingKind(trimmed) : undefined;
  if (!kind) return;
  const key = `${kind}:${trimmed}`;
  if (seen.has(key)) return;
  seen.add(key);
  findings.push({ selector: trimmed, kind });
}

/** Walk one level of rules, skipping layered and non-selector blocks and grouping through conditionals. */
function walkRules(input: { rules: readonly CssRule[]; findings: HostCssFinding[]; seen: Set<string> }): void {
  for (const rule of input.rules) {
    if (rule.block === undefined) continue;
    const name = atName(rule.prelude);
    if (!name) recordList(input, rule.prelude);
    else if (groupingAtRules.has(name)) walkRules({ ...input, rules: splitCssRules(rule.block) });
  }
}

function recordList(input: { findings: HostCssFinding[]; seen: Set<string> }, prelude: string): void {
  for (const selector of splitSelectorList(prelude)) record(input.findings, input.seen, selector);
}

/**
 * Report unlayered host CSS rules that target bare elements or the plugin's `.jini-*` classes,
 * including selectors inside `@media`/`@supports`/`@container` and selector lists. Rules inside
 * `@layer`, keyframes and other non-selector at-rules are ignored, as are attribute values,
 * quoted strings and unrelated class names.
 * @complexity O(n) in css length per nesting level.
 */
export function diagnoseHostCss(required: { css: string }, _optional: Record<string, never> = {}): HostCssFinding[] {
  const findings: HostCssFinding[] = [];
  walkRules({ rules: splitCssRules(required.css), findings, seen: new Set() });
  return findings;
}
