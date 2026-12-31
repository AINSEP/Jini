/** @file Records the owner's Keep, Ask or Remove for one known tracker host in the published policy. */
import type { ConsentConfig, ConsentHostChoice } from '@jini-ai/core/contracts/site/cookie-consent';
import { ToolInputError } from '@jini-ai/core';
import { validateScripts } from '../contracts/scripts.js';
import { KNOWN_TRACKERS, resolveTracker } from '../contracts/trackers.js';
import type { ConsentServicePorts } from './service.js';
import type { SiteConsentRevision, SiteConsentState, SiteConsentStore } from './revisions.js';

export type HostDecision = { principalId: string; host: string; signal?: AbortSignal | undefined } & ConsentHostChoice;

async function declared(ports: ConsentServicePorts, host: string): Promise<boolean> {
  const evidence = await ports.declarationEvidence?.({ path: '/' });
  return validateScripts({ scripts: evidence?.scripts }).scripts.some(script =>
    resolveTracker(script, { trackers: ports.trackers })?.tracker.host === host);
}

async function decisionFor({ host, choice, category }: HostDecision, ports: ConsentServicePorts): Promise<ConsentHostChoice> {
  const trackers = ports.trackers ?? KNOWN_TRACKERS;
  if (!trackers.some(tracker => tracker.host === host) && !await declared(ports, host)) throw new ToolInputError({ message: `Unknown tracker host: ${host}.` });
  return category ? { choice, category } : { choice };
}

const unchanged = (config: ConsentConfig, host: string, next: ConsentHostChoice) => {
  const current = config.hostChoices?.[host];
  return current?.choice === next.choice && current.category === next.category;
};

const withChoice = (config: ConsentConfig, host: string, choice: ConsentHostChoice): ConsentConfig =>
  ({ ...config, hostChoices: { ...config.hostChoices, [host]: choice } });

const headIds = ({ draft, published }: SiteConsentState) => ({ draftId: draft?.id ?? null, publishedId: published?.id ?? null });

/** An unpublished owner draft stays unpublished: it is set aside, then saved again on top, also when
 * publishing fails. */
async function publishOver({ store, state, next, rebased, signal }: {
  store: SiteConsentStore; state: SiteConsentState; next: SiteConsentRevision; rebased: SiteConsentRevision | null; signal: AbortSignal | undefined;
}) {
  const { draftId, publishedId } = headIds(state);
  await store.saveDraft({ revision: next, expectedDraftId: draftId, signal });
  try {
    await store.publish({ draftId: next.id, expectedPublishedId: publishedId, signal });
  } finally {
    if (rebased) await store.saveDraft({ revision: rebased, expectedDraftId: next.id });
  }
}

/** A choice never changes whether consent is on.
 * @complexity One policy read and at most two appended revisions and one publication. */
export function createSiteConsentHostDecision({ ports, authorize, unpublishedPolicy }: {
  ports: ConsentServicePorts;
  authorize: (required: { principalId: string; write: boolean }) => Promise<SiteConsentStore>;
  unpublishedPolicy: () => Promise<ConsentConfig>;
}) {
  return async function decideHost(input: HostDecision, _optional = {}) {
    const { principalId, host, signal } = input;
    const store = await authorize({ principalId, write: true });
    const decision = await decisionFor(input, ports);
    const state = await store.read({});
    const { draftId, publishedId } = headIds(state);
    const base = state.published ? state.published.config : await unpublishedPolicy();
    if (unchanged(base, host, decision)) return { changed: false, revisionId: publishedId };
    const revision = (config: ConsentConfig) => ({ id: ports.ids.newId(), config: withChoice(config, host, decision), actorId: principalId, createdAt: ports.clock.nowIso() });
    const next = revision(base);
    const rebased = state.draft && draftId !== publishedId ? revision(state.draft.config) : null;
    await publishOver({ store, state, next, rebased, signal });
    try { await ports.published?.(); }
    catch (error) { ports.reportConsentFailure({ message: 'The tracker choice was saved, but the public preview could not refresh. A later request will try again.', error }); }
    return { changed: true, revisionId: next.id };
  };
}
