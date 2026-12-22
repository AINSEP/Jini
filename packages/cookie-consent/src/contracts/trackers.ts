/** @file Known tracker hosts, held until consent even when nobody declared them. */
import type { Category } from '../contract.js';

export type TrackerCategory = Exclude<Category, 'necessary'>;
/** `host` also covers its subdomains. `path` limits an entry on a host that serves other things too. */
export interface KnownTracker { host: string; path?: string; name: string; category: TrackerCategory }
/** An owner's decision for one listed host: `keep` delivers it, `ask` holds it for `category`, `remove` never loads it. */
export interface HostChoice { choice: 'keep' | 'ask' | 'remove'; category?: TrackerCategory | undefined }
export type HostChoices = Readonly<Record<string, HostChoice>>;
/** `category: ''` matches no visitor choice, so the item stays inert. */
export interface TrackerHold { tracker: KnownTracker; category: TrackerCategory | '' }

// A shared host such as s.pinimg.com is listed only with the tracker's path. c.bing.com has no safe path, so it is not listed.
export const KNOWN_TRACKERS: readonly KnownTracker[] = [
  { host: 'googletagmanager.com', name: 'Google Tag Manager and Google tag', category: 'analytics' },
  { host: 'google-analytics.com', name: 'Google Analytics', category: 'analytics' },
  { host: 'googleadservices.com', name: 'Google Ads conversion tracking', category: 'marketing' },
  { host: 'googleads.g.doubleclick.net', name: 'Google Ads remarketing', category: 'marketing' },
  { host: 'connect.facebook.net', name: 'Meta Pixel', category: 'marketing' },
  { host: 'facebook.com', path: '/tr', name: 'Meta Pixel', category: 'marketing' },
  { host: 'analytics.tiktok.com', name: 'TikTok Pixel', category: 'marketing' },
  { host: 'snap.licdn.com', name: 'LinkedIn Insight Tag', category: 'marketing' },
  { host: 'px.ads.linkedin.com', name: 'LinkedIn Insight Tag', category: 'marketing' },
  { host: 'bat.bing.com', name: 'Microsoft Advertising', category: 'marketing' },
  { host: 'static.ads-twitter.com', name: 'X Pixel', category: 'marketing' },
  { host: 'sc-static.net', path: '/scevent.min.js', name: 'Snap Pixel', category: 'marketing' },
  { host: 'ct.pinterest.com', name: 'Pinterest Tag', category: 'marketing' },
  { host: 's.pinimg.com', path: '/ct/', name: 'Pinterest Tag', category: 'marketing' },
  { host: 'hotjar.com', name: 'Hotjar', category: 'analytics' },
  { host: 'clarity.ms', name: 'Microsoft Clarity', category: 'analytics' },
  { host: 'fullstory.com', name: 'FullStory', category: 'analytics' },
  { host: 'cdn.logrocket.io', name: 'LogRocket', category: 'analytics' },
  { host: 'cdn.lr-ingest.io', name: 'LogRocket', category: 'analytics' },
  { host: 'cdn.mouseflow.com', name: 'Mouseflow', category: 'analytics' },
  { host: 'smartlook.com', name: 'Smartlook', category: 'analytics' },
  { host: 'cdn.inspectlet.com', name: 'Inspectlet', category: 'analytics' },
  { host: 'script.crazyegg.com', name: 'Crazy Egg', category: 'analytics' },
  { host: 'widget.intercom.io', name: 'Intercom chat', category: 'functional' },
  { host: 'js.driftt.com', name: 'Drift chat', category: 'functional' },
  { host: 'client.crisp.chat', name: 'Crisp chat', category: 'functional' },
  { host: 'embed.tawk.to', name: 'Tawk.to chat', category: 'functional' },
  { host: 'code.tidio.co', name: 'Tidio chat', category: 'functional' },
  { host: 'cdn.livechatinc.com', name: 'LiveChat', category: 'functional' },
];

function underPath(pathname: string, path: string): boolean {
  return pathname === path || pathname.startsWith(path.endsWith('/') ? path : `${path}/`);
}

/** The listed tracker a resource URL points at, if any. Relative URLs belong to the site and never match.
 * @complexity O(listed hosts). */
export function matchTracker({ src }: { src: string }, _optional = {}): KnownTracker | undefined {
  let url: URL;
  try { url = new URL(src.trim(), 'https://site.invalid'); } catch { return undefined; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  const host = url.hostname.replace(/\.$/, '');
  return KNOWN_TRACKERS.find(tracker => (host === tracker.host || host.endsWith(`.${tracker.host}`)) &&
    (tracker.path === undefined || underPath(url.pathname, tracker.path)));
}

function ownerChoice(tracker: KnownTracker, choices: HostChoices | undefined) {
  return choices && Object.hasOwn(choices, tracker.host) ? choices[tracker.host] : undefined;
}

/** Whether a URL must be held, and for which category. `null` means deliver it as authored.
 * @complexity O(listed hosts). */
export function trackerHold({ src }: { src: string }, { choices }: { choices?: HostChoices | undefined } = {}): TrackerHold | null {
  const tracker = matchTracker({ src });
  if (!tracker) return null;
  const owner = ownerChoice(tracker, choices);
  if (owner?.choice === 'keep') return null;
  if (owner?.choice === 'remove') return { tracker, category: '' };
  return { tracker, category: owner?.category ?? tracker.category };
}
