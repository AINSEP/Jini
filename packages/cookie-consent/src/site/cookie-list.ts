import { escapeHtml } from '@jini-ai/core/text';
import { OPTIONAL, type Category, type DeclaredScript } from '../contract.js';
import { consentSourceHost } from './trackers.js';
import type { TrackerFinding } from './host-policy.js';

export interface InventoryCookie {
  name: string;
  category: Category;
  host?: string;
  purpose?: string;
}

export interface ConsentCookieInventory {
  cookies?: readonly InventoryCookie[];
  trackers?: readonly TrackerFinding[];
  declarations?: readonly DeclaredScript[];
}

export interface ConsentCookieListEntry {
  kind: 'cookie' | 'tracker' | 'script';
  name: string;
  host: string | null;
  categories: readonly Category[];
  purpose: string | null;
}

function scriptLabel(src: string): string | undefined {
  try {
    const url = new URL(src, 'https://consent.invalid');
    return ['http:', 'https:'].includes(url.protocol) ? url.pathname : undefined;
  } catch {
    return undefined;
  }
}

/** An optional script is shown as a script. The inventory cannot infer a cookie name from its URL. */
function optionalScript(script: DeclaredScript, trackerHosts: ReadonlyMap<string, TrackerFinding>): ConsentCookieListEntry[] {
  const categories = script.consent?.filter(category => OPTIONAL.some(optional => optional === category)) ?? [];
  if (!categories.length) return [];
  const host = consentSourceHost({ src: script.src }) ?? null;
  const tracker = host && trackerHosts.get(host);
  if (tracker) {
    // Delivery requires both the host category and any extra purposes on the declaration.
    return tracker.decision === 'remove' ? [] : [
      { kind: 'tracker', name: tracker.vendor ?? tracker.host, host, categories, purpose: null },
    ];
  }
  const name = scriptLabel(script.src);
  return name ? [{ kind: 'script', name, host, categories, purpose: null }] : [];
}

/** Build disclosure rows from supplied inventory, excluding removals and redacting script URLs. */
export function buildConsentCookieList({ cookies = [], trackers = [], declarations = [] }: ConsentCookieInventory, _optional = {}): ConsentCookieListEntry[] {
  const trackerHosts = new Map(trackers.map(tracker => [tracker.host, tracker]));
  const entries: ConsentCookieListEntry[] = [
    ...cookies.map(({ name, host, category, purpose }) => ({
      kind: 'cookie' as const, name, host: host ?? null, categories: [category], purpose: purpose ?? null,
    })),
    ...trackers.filter(({ decision }) => decision !== 'remove').map(({ host, vendor, category }) => ({
      kind: 'tracker' as const, name: vendor ?? host, host, categories: [category], purpose: null,
    })),
    ...declarations.flatMap(script => optionalScript(script, trackerHosts)),
  ];
  const unique = new Map<string, ConsentCookieListEntry>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.kind, entry.name, entry.host]);
    const prior = unique.get(key);
    unique.set(key, prior ? { ...prior, categories: [...new Set([...prior.categories, ...entry.categories])], purpose: prior.purpose ?? entry.purpose } : entry);
  }
  return [...unique.values()];
}

const COLUMNS = ['Name', 'Type', 'Host', 'Category', 'Purpose'];

function cells({ name, kind, host, categories, purpose }: ConsentCookieListEntry): string[] {
  return [name, kind, host ?? '', categories.join(', '), purpose ?? ''];
}

function markdownCell(value: string): string {
  return escapeHtml({ text: value.split(/[\r\n]+/).map(line => line.trim()).join(' ') }).replace(/[\\|`*_~[\]!]/g, '\\$&');
}

/** Render neutral privacy-page content. All inventory text is escaped at the output boundary. */
export function renderConsentCookieList({ entries, format }: {
  entries: readonly ConsentCookieListEntry[];
  format: 'html' | 'markdown';
}, _optional = {}): string {
  if (entries.length === 0) return '';
  if (format === 'markdown') {
    const line = (values: string[]) => '| ' + values.map(markdownCell).join(' | ') + ' |';
    return [line(COLUMNS), line(COLUMNS.map(() => '---')), ...entries.map(entry => line(cells(entry)))].join('\n');
  }
  const row = (values: string[], tag: 'th' | 'td') => '<tr>' + values.map(value => `<${tag}>${escapeHtml({ text: value })}</${tag}>`).join('') + '</tr>';
  return '<table><thead>' + row(COLUMNS, 'th') + '</thead><tbody>' + entries.map(entry => row(cells(entry), 'td')).join('') + '</tbody></table>';
}
