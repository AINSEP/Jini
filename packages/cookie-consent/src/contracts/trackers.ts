/** @file Known tracker hosts, held until consent even when nobody declared them. */
import type { Category, DeclaredScript } from '../contract.js';

/** Pass a replacement list or [...KNOWN_TRACKERS, ...extra] per site. */
export interface TrackerOptions { trackers?: readonly KnownTracker[] | undefined; choices?: HostChoices | undefined }
export type TrackerCategory = Exclude<Category, 'necessary'>;
/** `host` also covers its subdomains. `path` limits an entry on a host that serves other things too. */
export interface KnownTracker { host: string; path?: string; name: string; vendor?: string; purpose?: string; category: TrackerCategory }
/** An owner's decision for one listed host: `keep` delivers it, `ask` holds it for `category`, `remove` never loads it. */
export interface HostChoice { choice: 'keep' | 'ask' | 'remove'; category?: TrackerCategory | undefined }
export type HostChoices = Readonly<Record<string, HostChoice>>;
/** `category: ''` matches no visitor choice, so the item stays inert. */
export interface TrackerHold { tracker: KnownTracker; category: TrackerCategory | '' }

// A shared host such as s.pinimg.com is listed only with the tracker's path. c.bing.com has no safe path, so it is not listed.
export const KNOWN_TRACKERS: readonly KnownTracker[] = [
  { host: 'googletagmanager.com', name: 'Google Tag Manager and Google tag', vendor: 'Google', purpose: 'Manage analytics and advertising tags', category: 'analytics' },
  { host: 'google-analytics.com', name: 'Google Analytics', vendor: 'Google', purpose: 'Measure visits and site usage', category: 'analytics' },
  { host: 'googleadservices.com', name: 'Google Ads conversion tracking', vendor: 'Google', purpose: 'Measure advertising conversions', category: 'marketing' },
  { host: 'googleads.g.doubleclick.net', name: 'Google Ads remarketing', vendor: 'Google', purpose: 'Personalize remarketing', category: 'marketing' },
  { host: 'connect.facebook.net', name: 'Meta Pixel', vendor: 'Meta', purpose: 'Measure campaign conversions', category: 'marketing' },
  { host: 'facebook.com', path: '/tr', name: 'Meta Pixel', vendor: 'Meta', purpose: 'Measure campaign conversions', category: 'marketing' },
  { host: 'analytics.tiktok.com', name: 'TikTok Pixel', vendor: 'TikTok', purpose: 'Measure campaign conversions', category: 'marketing' },
  { host: 'snap.licdn.com', name: 'LinkedIn Insight Tag', vendor: 'LinkedIn', purpose: 'Measure campaign conversions', category: 'marketing' },
  { host: 'px.ads.linkedin.com', name: 'LinkedIn Insight Tag', vendor: 'LinkedIn', purpose: 'Measure campaign conversions', category: 'marketing' },
  { host: 'bat.bing.com', name: 'Microsoft Advertising', vendor: 'Microsoft', purpose: 'Measure campaign conversions', category: 'marketing' },
  { host: 'static.ads-twitter.com', name: 'X Pixel', vendor: 'X', purpose: 'Measure campaign conversions', category: 'marketing' },
  { host: 'sc-static.net', path: '/scevent.min.js', name: 'Snap Pixel', vendor: 'Snap', purpose: 'Measure campaign conversions', category: 'marketing' },
  { host: 'ct.pinterest.com', name: 'Pinterest Tag', vendor: 'Pinterest', purpose: 'Measure campaign conversions', category: 'marketing' },
  { host: 's.pinimg.com', path: '/ct/', name: 'Pinterest Tag', vendor: 'Pinterest', purpose: 'Measure campaign conversions', category: 'marketing' },
  { host: 'hotjar.com', name: 'Hotjar', vendor: 'Hotjar', purpose: 'Analyze interactions and replay sessions', category: 'analytics' },
  { host: 'clarity.ms', name: 'Microsoft Clarity', vendor: 'Microsoft', purpose: 'Analyze interactions and replay sessions', category: 'analytics' },
  { host: 'fullstory.com', name: 'FullStory', vendor: 'FullStory', purpose: 'Analyze interactions and replay sessions', category: 'analytics' },
  { host: 'cdn.logrocket.io', name: 'LogRocket', vendor: 'LogRocket', purpose: 'Analyze interactions and replay sessions', category: 'analytics' },
  { host: 'cdn.lr-ingest.io', name: 'LogRocket', vendor: 'LogRocket', purpose: 'Analyze interactions and replay sessions', category: 'analytics' },
  { host: 'cdn.mouseflow.com', name: 'Mouseflow', vendor: 'Mouseflow', purpose: 'Analyze interactions and replay sessions', category: 'analytics' },
  { host: 'smartlook.com', name: 'Smartlook', vendor: 'Smartlook', purpose: 'Analyze interactions and replay sessions', category: 'analytics' },
  { host: 'cdn.inspectlet.com', name: 'Inspectlet', vendor: 'Inspectlet', purpose: 'Analyze interactions and replay sessions', category: 'analytics' },
  { host: 'script.crazyegg.com', name: 'Crazy Egg', vendor: 'Crazy Egg', purpose: 'Analyze interactions and replay sessions', category: 'analytics' },
  { host: 'widget.intercom.io', name: 'Intercom chat', vendor: 'Intercom', purpose: 'Provide live chat and record conversations', category: 'functional' },
  { host: 'js.driftt.com', name: 'Drift chat', vendor: 'Drift', purpose: 'Provide live chat and record conversations', category: 'functional' },
  { host: 'client.crisp.chat', name: 'Crisp chat', vendor: 'Crisp', purpose: 'Provide live chat and record conversations', category: 'functional' },
  { host: 'embed.tawk.to', name: 'Tawk.to chat', vendor: 'Tawk.to', purpose: 'Provide live chat and record conversations', category: 'functional' },
  { host: 'code.tidio.co', name: 'Tidio chat', vendor: 'Tidio', purpose: 'Provide live chat and record conversations', category: 'functional' },
  { host: 'cdn.livechatinc.com', name: 'LiveChat', vendor: 'LiveChat', purpose: 'Provide live chat and record conversations', category: 'functional' },
];

function underPath(pathname: string, path: string): boolean {
  return pathname === path || pathname.startsWith(path.endsWith('/') ? path : `${path}/`);
}

/** The listed tracker a resource URL points at, if any. Relative URLs belong to the site and never match.
 * @complexity O(listed hosts). */
export function matchTracker({ src }: { src: string }, { trackers = KNOWN_TRACKERS }: TrackerOptions = {}): KnownTracker | undefined {
  let url: URL;
  try { url = new URL(src.trim(), 'https://site.invalid'); } catch { return undefined; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  const host = url.hostname.replace(/\.$/, '');
  return trackers.find(tracker => (host === tracker.host || host.endsWith(`.${tracker.host}`)) &&
    (tracker.path === undefined || underPath(url.pathname, tracker.path)));
}

function ownerChoice(tracker: KnownTracker, choices: HostChoices | undefined) {
  return choices && Object.hasOwn(choices, tracker.host) ? choices[tracker.host] : undefined;
}

function declaredHost(src: string, category: TrackerCategory | undefined): KnownTracker | undefined {
  if (!category || !/^https?:\/\//i.test(src)) return undefined;
  try {
    const host = new URL(src).hostname.replace(/\.$/, '');
    return { host, name: host, vendor: host, purpose: 'Declared script', category };
  } catch { return undefined; }
}

function resolvedCategories(tracker: KnownTracker, declared: TrackerCategory[] | undefined, owner: HostChoice | undefined) {
  if (owner?.category) return [owner.category];
  return declared?.length ? declared : [tracker.category];
}

/** Resolve a listed or declared resource once for delivery and reporting. Explicit categories override declarations. */
export function resolveTracker({ src, consent }: DeclaredScript, options: TrackerOptions = {}) {
  const declared = consent?.filter((value): value is TrackerCategory => value !== 'necessary');
  const listed = matchTracker({ src }, options);
  const tracker = listed ?? declaredHost(src, declared?.[0]);
  if (!tracker) return undefined;
  const owner = ownerChoice(tracker, options.choices);
  const categories = resolvedCategories(tracker, declared, owner);
  return { tracker, listed: Boolean(listed), explicit: Boolean(owner), decision: owner?.choice ?? 'ask', categories };
}

/** Whether a URL must be held, and for which category. `null` means deliver it as authored.
 * @complexity O(listed hosts). */
export function trackerHold({ src }: { src: string }, { choices, trackers }: TrackerOptions = {}): TrackerHold | null {
  const resolved = resolveTracker({ src }, { choices, trackers });
  if (!resolved || resolved.decision === 'keep') return null;
  return { tracker: resolved.tracker, category: resolved.decision === 'remove' ? '' : resolved.categories[0]! };
}
