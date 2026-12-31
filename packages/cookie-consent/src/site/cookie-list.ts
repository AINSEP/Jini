/** @file A cookie and service list for the privacy page, built from the consent policy. It reports the
 * choice cookie and the services this package knows about; it cannot see cookies that code sets itself. */
import { escapeHtml } from '@jini-ai/core/text';
import { CONSENT_COOKIE, type Category, type ConsentConfig, type DeclaredScript } from '../contract.js';
import { holdTrackerScripts, validateScripts } from '../contracts/scripts.js';
import { KNOWN_TRACKERS, matchTracker, trackerHold, type HostChoices, type KnownTracker } from '../contracts/trackers.js';
import type { TrackerFinding } from './hold-trackers.js';
import { DEFAULT_COPY } from '../render/banner.js';

export interface CookieListEntry { vendor: string; category: Category; purpose: string; hosts: string[] }

/** Combine inventories from one or more pages. An empty hosts array means first-party storage. */
export function cookieList({ findings }: { findings: readonly TrackerFinding[] }, _optional = {}): CookieListEntry[] {
  const groups = new Map<string, CookieListEntry>();
  for (const { vendor, category, purpose, host, decision } of findings) {
    if (decision === 'remove') continue;
    const key = JSON.stringify([vendor, category, purpose]);
    const entry: CookieListEntry = groups.get(key) ?? { vendor, category, purpose, hosts: [] };
    if (host && !entry.hosts.includes(host)) entry.hosts.push(host);
    groups.set(key, entry);
  }
  return [{ vendor: 'This site', category: 'necessary', purpose: 'Remember consent choices (' + CONSENT_COOKIE + ')', hosts: [] }, ...groups.values()];
}

export interface CookieListCopy {
  heading: string; name: string; category: string; loads: string; always: string; afterAllow: string; updated: string;
  categoryLabels: Readonly<Record<Category, string>>;
}
export const DEFAULT_COOKIE_LIST_COPY: Readonly<CookieListCopy> = Object.freeze({
  heading: 'Cookies and services', name: 'Name', category: 'Category', loads: 'When it loads',
  always: 'Always', afterAllow: 'After you allow it', updated: 'Last updated',
  // The banner's "(always on)" would repeat the last column here.
  categoryLabels: { ...DEFAULT_COPY.categoryLabels, necessary: 'Necessary' },
});

/** The site's saved consent choices, with the scripts it declares. */
type CookieListConfig = Pick<ConsentConfig, 'hostChoices'> & { scripts?: readonly DeclaredScript[] | undefined };

interface Row { name: string; categories: readonly Category[] }

const needsConsent = (categories: readonly Category[]) => categories.some(category => category !== 'necessary');

function trackerRow(tracker: KnownTracker, choices: HostChoices | undefined): Row[] {
  const hold = trackerHold({ src: `https://${tracker.host}${tracker.path ?? '/'}` }, { choices });
  if (!hold) return [{ name: tracker.name, categories: [tracker.category] }];
  return hold.category === '' ? [] : [{ name: tracker.name, categories: [hold.category] }];
}

function scriptRows(scripts: CookieListConfig['scripts'], choices: HostChoices | undefined): Row[] {
  const declared = validateScripts({ scripts }).scripts.filter(({ src }) => !matchTracker({ src }));
  return holdTrackerScripts({ scripts: declared }, { choices }).map(({ src, consent }) => ({
    name: /^(?:https?:)?\/\//.test(src) ? new URL(src, 'https://site.invalid').hostname : src,
    categories: consent?.length ? consent : ['necessary'],
  }));
}

/** Listed once per service, however many of its hosts were seen. */
function trackerRows({ scripts, hostChoices }: CookieListConfig, held: readonly { host: string }[]): Row[] {
  const hosts = new Set([...held.map(item => item.host), ...Object.keys(hostChoices ?? {})]);
  for (const { src } of validateScripts({ scripts }).scripts) {
    const tracker = matchTracker({ src });
    if (tracker) hosts.add(tracker.host);
  }
  const rows = KNOWN_TRACKERS.filter(tracker => hosts.has(tracker.host)).flatMap(tracker => trackerRow(tracker, hostChoices));
  return [...new Map(rows.map(row => [row.name, row])).values()];
}

/** A kept tracker is delivered without asking, although it still has a category. */
function kept(row: Row, choices: HostChoices | undefined): boolean {
  return KNOWN_TRACKERS.some(tracker => tracker.name === row.name && choices?.[tracker.host]?.choice === 'keep');
}

function renderRow(row: Row, choices: HostChoices | undefined, copy: CookieListCopy): string {
  const loads = needsConsent(row.categories) && !kept(row, choices) ? copy.afterAllow : copy.always;
  const cells = [row.name, row.categories.map(category => copy.categoryLabels[category]).join(', '), loads];
  return `<tr>${cells.map(text => `<td>${escapeHtml({ text })}</td>`).join('')}</tr>`;
}

/** HTML for the privacy page. `held` is what `holdTrackerTags` reported for the site's pages. The date
 * reads as UTC until the browser client rewrites it in the viewer's time zone.
 * @complexity O(scripts × listed hosts). */
export function cookieListHtml(
  { config, updatedAt }: { config: CookieListConfig; updatedAt: number },
  { held = [], copy = {} }: { held?: readonly { host: string }[] | undefined; copy?: Partial<CookieListCopy> | undefined } = {},
): string {
  const text = { ...DEFAULT_COOKIE_LIST_COPY, ...copy };
  const rows: Row[] = [{ name: CONSENT_COOKIE, categories: ['necessary'] }, ...trackerRows(config, held), ...scriptRows(config.scripts, config.hostChoices)];
  const head = [text.name, text.category, text.loads].map(label => `<th scope="col">${escapeHtml({ text: label })}</th>`).join('');
  const at = new Date(updatedAt).toISOString();
  return `<section data-jini-cookie-list><h2>${escapeHtml({ text: text.heading })}</h2>` +
    `<table><thead><tr>${head}</tr></thead><tbody>${rows.map(row => renderRow(row, config.hostChoices, text)).join('')}</tbody></table>` +
    `<p>${escapeHtml({ text: text.updated })} <time data-jini-consent-date datetime="${at}">${at.slice(0, 10)}</time></p></section>`;
}
