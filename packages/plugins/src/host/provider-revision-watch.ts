import { orFallback } from '@jini-ai/core/errors/idioms';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { PluginProviderApplyResult } from './provider-host.js';

/** A provider-config row from a store that records when the key was attached. */
export interface ProviderRevisionRow { readonly id: string; readonly revision: number; readonly attached_at: string }
/** A provider-config row from a store without attachment times. */
export interface SiteProviderRevisionRow { readonly id: string; readonly revision: number }

export interface WatchProviderRevisionsRequired {
  read: () => Promise<readonly ProviderRevisionRow[]>;
  /** The plugin a key id belongs to, or `undefined` for keys that are not provider config. Host-owned key format. */
  pluginIdOf: (required: { keyId: string }) => string | undefined;
  reapply: (required: { pluginId: string }) => Promise<PluginProviderApplyResult>;
}

export interface WatchProviderRevisionsOptional {
  reporter?: Pick<ErrorReporter, 'record'>;
  readSite?: () => Promise<readonly SiteProviderRevisionRow[]>;
  schedule?: (required: { run: () => Promise<void>; intervalMs: number }) => () => void;
}

const POLL_INTERVAL_MS = 30_000;

/** Keep site and project revisions distinct even when both stores contain the same provider id. */
function revisionSnapshot({ project, site, pluginIdOf }: {
  project: readonly ProviderRevisionRow[];
  site: readonly SiteProviderRevisionRow[];
  pluginIdOf: WatchProviderRevisionsRequired['pluginIdOf'];
}): Map<string, string> {
  const entries = new Map<string, string[]>();
  for (const [scope, rows] of [['project', project], ['site', site]] as const) for (const row of rows) {
    const pluginId = pluginIdOf({ keyId: row.id });
    if (!pluginId) continue;
    const revisions = entries.get(pluginId) ?? [];
    revisions.push(`${scope}:${row.revision}:${'attached_at' in row ? row.attached_at : ''}`);
    entries.set(pluginId, revisions);
  }
  return new Map([...entries].map(([id, values]) => [id, JSON.stringify(values.sort())]));
}

async function readSnapshot(
  { read, readSite, pluginIdOf }: Pick<WatchProviderRevisionsRequired, 'read' | 'pluginIdOf'> & { readSite: NonNullable<WatchProviderRevisionsOptional['readSite']> },
  _optional = {},
): Promise<Map<string, string>> {
  // Start both reads inside promises so a synchronous host throw cannot abandon its sibling.
  const [project, site] = await Promise.all([Promise.resolve().then(read), Promise.resolve().then(readSite)]);
  return revisionSnapshot({ project, site, pluginIdOf });
}

function intervalSchedule({ run, intervalMs }: { run: () => Promise<void>; intervalMs: number }): () => void {
  const timer = setInterval(() => void run(), intervalMs);
  (timer as unknown as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}

/**
 * One metadata query per store every 30 seconds; both processes observe saved revisions and detachments.
 * Reapplies each plugin whose revision set changed (including appearing or disappearing).
 * @returns Stop function: no reapply runs after it.
 */
export function watchProviderRevisions(
  { read, pluginIdOf, reapply }: WatchProviderRevisionsRequired,
  { readSite = async () => [], schedule = intervalSchedule, reporter }: WatchProviderRevisionsOptional = {},
): () => void {
  const applied = new Map<string, string>();
  const applyOutages = new Set<string>();
  let readOutage = false;
  let running = false;
  let closed = false;
  function reportReadFailure({ error, step }: { error: unknown; step: string }): void {
    if (closed || readOutage) return;
    readOutage = true;
    reporter?.record({ error, step, operation: 'plugin.provider-revision' });
  }

  function reportApplyFailure({ pluginId, error, step }: { pluginId: string; error: unknown; step: string }): void {
    if (closed || applyOutages.has(pluginId)) return;
    applyOutages.add(pluginId);
    reporter?.record({ error, step, operation: 'plugin.provider-revision' }, { attributes: { 'plugin.id': pluginId } });
  }

  async function applyRevision({ pluginId, revision }: { pluginId: string; revision: string | undefined }): Promise<void> {
    await orFallback({ step: 'Reapply provider configuration', fallback: undefined, work: async () => {
      const result = await reapply({ pluginId });
      if (result !== 'now' && result !== 'restart') throw new Error('Provider configuration could not be activated.');
      // Advance each plugin independently so a failing sibling cannot replay completed work.
      applyOutages.delete(pluginId);
      if (revision === undefined) applied.delete(pluginId);
      else applied.set(pluginId, revision);
    } }, { observe: failure => reportApplyFailure({ pluginId, ...failure }) });
  }

  async function check(): Promise<void> {
    if (running || closed) return;
    running = true;
    try {
      const next = await orFallback({ work: () => readSnapshot({ read, readSite, pluginIdOf }), step: 'Read provider revisions', fallback: undefined }, { observe: reportReadFailure });
      if (!next) return; // A transient store read must not terminate the site's polling loop.
      readOutage = false;
      for (const pluginId of new Set([...applied.keys(), ...next.keys(), ...applyOutages])) {
        if (closed) break;
        const revision = next.get(pluginId);
        if (applied.get(pluginId) !== revision || applyOutages.has(pluginId)) await applyRevision({ pluginId, revision });
      }
    } finally { running = false; }
  }
  void check();
  const cancel = schedule({ run: check, intervalMs: POLL_INTERVAL_MS });
  return () => { closed = true; cancel(); };
}
