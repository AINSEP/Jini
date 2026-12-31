/** Declared assets are data; no HTML or script body is inspected. */
import { CATEGORIES, type Category, type ConsentState, type DeclaredScript } from '../contract.js';
import { matchTracker, trackerHold, type HostChoices, type TrackerOptions } from './trackers.js';

const onlyNecessary = (consent: DeclaredScript['consent']) =>
  consent === undefined || (Array.isArray(consent) && consent.length > 0 && consent.every(category => category === 'necessary'));

/** A known tracker is delivered here only after the owner chose Keep; `heldWhenConsentOff: false` does not release it. */
export function scriptsDeliveredWhenConsentOff({ scripts, config }: {
  scripts: readonly DeclaredScript[]; config: { heldWhenConsentOff?: boolean | undefined; hostChoices?: HostChoices | undefined };
}, { trackers }: TrackerOptions = {}): readonly DeclaredScript[] {
  return scripts.filter(({ src, consent }) => {
    if (matchTracker({ src }, { trackers })) return trackerHold({ src }, { choices: config.hostChoices, trackers }) === null;
    return config.heldWhenConsentOff === false || onlyNecessary(consent);
  });
}

/** Known trackers gain their category even when nobody declared one; removed hosts are dropped and
 * kept ones lose any declared category, so they load without asking.
 * @complexity O(scripts × listed hosts). */
export function holdTrackerScripts({ scripts }: { scripts: readonly DeclaredScript[] }, options: TrackerOptions = {}): DeclaredScript[] {
  return scripts.flatMap(script => {
    const hold = trackerHold({ src: script.src }, options);
    if (!hold) return [matchTracker({ src: script.src }, options) ? { src: script.src } : script];
    if (hold.category === '') return [];
    return [onlyNecessary(script.consent) ? { ...script, consent: [hold.category] } : script];
  });
}

/** All purposes must be effectively allowed, including receipt and privacy-signal restrictions. */
export function allows({ state, consent = [] }: { state: Pick<ConsentState, 'allowed'>; consent?: readonly Category[] | undefined }, _optional = {}): boolean {
  return consent.every(category => CATEGORIES.includes(category) && state.allowed[category as keyof typeof state.allowed] === true);
}

function validSrc(src: string): boolean {
  if (!/^(?:https?:\/\/|\/(?!\/)|\.\.?\/)/.test(src)) return false;
  try { return ['http:', 'https:'].includes(new URL(src, 'https://declared.invalid').protocol); }
  catch { return false; }
}

function validScript(value: unknown): value is DeclaredScript {
  if (!value || typeof value !== 'object') return false;
  const { src, consent } = value as DeclaredScript;
  if (typeof src !== 'string' || !src.trim() || /[\s\\]/.test(src)) return false;
  if (!validSrc(src)) return false;
  return consent === undefined || Array.isArray(consent) && consent.every(c => CATEGORIES.includes(c));
}

/** Malformed declarations never become executable assets; diagnostics identify their array position. */
export function validateScripts({ scripts }: { scripts: unknown }, _optional = {}): { scripts: DeclaredScript[]; problems: string[] } {
  if (scripts === undefined) return { scripts: [], problems: [] };
  if (!Array.isArray(scripts)) return { scripts: [], problems: ['scripts must be an array'] };
  const accepted: DeclaredScript[] = [];
  const problems: string[] = [];
  scripts.forEach((entry, index) => {
    if (validScript(entry)) accepted.push({ src: entry.src, ...(entry.consent && { consent: [...entry.consent] }) });
    else problems.push(`scripts[${index}] needs an HTTP(S) or relative src and known consent categories`);
  });
  return { scripts: accepted, problems };
}
