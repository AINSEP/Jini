/** The in-process index of installed packages, one per ports instance. Package folders are addressed
 * by digest, so indexing the same folder again only repeats the same reads.
 *
 * A held index is never an integrity decision: the digest and ledger gates compare names, and file
 * content is read live by its consumer. Install, update recovery and identity admission index or
 * read packages themselves and do not come through here.
 *
 * Another process can change a folder, so every lookup still stats the package root and its
 * manifest: a replaced folder, an edited manifest or an added root file is indexed again, and a
 * folder that is gone is not listed at all (the caller's directory read comes first). A file edited
 * in place deeper in a frozen package is seen at the next process start. */
import path from 'node:path';
import { createInstalledPackageIndex } from './installed-package-index.js';
import type { InstalledPackageRoot } from './installed-package-roots.js';
import type { AgentPluginLifecyclePorts } from './ports.js';
import type { InstalledAgentPlugin } from '@jini-ai/core/contracts/site/agent-plugins-lifecycle';

/** Least recently used entries go first beyond this many package revisions. */
export const INSTALLED_INDEX_CACHE_LIMIT = 512;

interface HeldIndex {
  readonly archiveDigest: string;
  readonly stamp: string;
  readonly plugin: Promise<InstalledAgentPlugin>;
}

function buildCache(ports: AgentPluginLifecyclePorts) {
  const held = new Map<string, HeldIndex>();
  const { indexInstalledRoot } = createInstalledPackageIndex({ ports });
  const stat = ports.filesystem.stat.bind(ports.filesystem);

  async function stampOf(packageRoot: string): Promise<string> {
    const [folder, manifest] = await Promise.all([stat(packageRoot), stat(path.join(packageRoot, 'plugin.json'))]);
    return [folder.ino, folder.mtimeMs, folder.ctimeMs, manifest.ino, manifest.size, manifest.mtimeMs, manifest.ctimeMs].join(':');
  }

  function remember(key: string, entry: HeldIndex): void {
    held.delete(key);
    held.set(key, entry);
    if (held.size > INSTALLED_INDEX_CACHE_LIMIT) held.delete(held.keys().next().value as string);
  }

  /** Concurrent callers share one in-flight read. A failed read is never kept. */
  async function indexRoot({ packageRoot, archiveDigest }: InstalledPackageRoot): Promise<InstalledAgentPlugin> {
    const stamp = await stampOf(packageRoot);
    const key = `${packageRoot}\0${archiveDigest}`;
    const current = held.get(key);
    if (current?.stamp === stamp) {
      remember(key, current);
      return current.plugin;
    }
    const entry: HeldIndex = { archiveDigest, stamp, plugin: indexInstalledRoot({ packageRoot, archiveDigest }) };
    remember(key, entry);
    entry.plugin.catch(() => { if (held.get(key) === entry) held.delete(key); });
    return entry.plugin;
  }

  /** Drops every held revision with this digest, after this process moved or published one. */
  function forget(archiveDigest: string): void {
    for (const [key, entry] of held) if (entry.archiveDigest === archiveDigest) held.delete(key);
  }

  return { indexRoot, forget };
}

const instances = new WeakMap<AgentPluginLifecyclePorts, ReturnType<typeof buildCache>>();
/** Internal composition; one cache per injected host context. */
export function createInstalledIndexCache(ports: AgentPluginLifecyclePorts, _optional: Record<string, never> = {}) {
  let instance = instances.get(ports);
  if (!instance) { instance = buildCache(ports); instances.set(ports, instance); }
  return instance;
}
