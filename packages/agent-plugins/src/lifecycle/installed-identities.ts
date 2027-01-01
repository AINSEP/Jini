import path from 'node:path';
import { resolveAgentPluginLifecycleNamespace } from '../core/identity-namespace.js';
import { AgentPluginInstallError } from '../core/install-errors.js';
import { isUnreadableFault, listInstalledPackageRoots, type InstalledPackageRoot } from './installed-package-roots.js';
import { createPersistentStateModule } from './persistent-state.js';
import type { AgentPluginLifecyclePorts } from './ports.js';
import { readPluginIdentity, type assertPluginIdentityAvailable } from '@jini-ai/core/plugin-directory';

type Snapshot = Map<string, { stamp: string; identity: InstalledIdentity }>;
const snapshots = new WeakMap<AgentPluginLifecyclePorts, Snapshot>();

/** Commit only a successful single admission's observations. A batch builds its own fresh list. */
export async function withInstalledIdentities<T>({ ports, workspaceRoot, run }: {
  ports: AgentPluginLifecyclePorts; workspaceRoot: string; run: (installed: InstalledIdentity[]) => Promise<T>;
}) {
  const next: Snapshot = new Map();
  const installed = await readInstalledIdentities({ ports, workspaceRoot }, next);
  const result = await run(installed);
  snapshots.set(ports, next);
  return result;
}

async function manifestStamp(ports: AgentPluginLifecyclePorts, file: string) {
  const info = await ports.filesystem.stat(file, { bigint: true });
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
}

export type InstalledIdentity = Parameters<typeof assertPluginIdentityAvailable>[0]["installed"][number];

const IDENTITY_READ_ATTEMPTS = 3;
const IDENTITY_READ_RETRY_MS = 50;

/** Retries a read that failed with a fault that may pass. One that keeps failing refuses the
 * install: an identity list with a hole in it would admit a duplicate id. */
async function readForIdentity<T>({ ports, subject, read }: {
  ports: AgentPluginLifecyclePorts;
  subject: string;
  read: () => Promise<T>;
}): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try { return await read(); }
    catch (error) {
      if (!isUnreadableFault(error)) throw error;
      if (attempt === IDENTITY_READ_ATTEMPTS) throw identityUnverifiable({ ports, subject, cause: error });
      await ports.clock.sleep({ ms: IDENTITY_READ_RETRY_MS });
    }
  }
}

function identityUnverifiable({ ports, subject, cause }: { ports: AgentPluginLifecyclePorts; subject: string; cause: unknown }): AgentPluginInstallError {
  const message = `${subject} could not be read (${(cause as NodeJS.ErrnoException).code}), so a duplicate plugin id cannot be ruled out. Nothing was installed. Check the installed plugin files and their permissions, then try again.`;
  ports.onEvent?.({ event: 'agent-plugin-identity-warning', message });
  return new AgentPluginInstallError({ code: 'IDENTITY_UNVERIFIABLE', message }, { cause });
}

async function readManifestIdentity({ ports, root, manifestPath, subject }: {
  ports: AgentPluginLifecyclePorts;
  root: InstalledPackageRoot;
  manifestPath: string;
  subject: string;
}, next?: Snapshot): Promise<InstalledIdentity> {
  const stamp = () => readForIdentity({ ports, subject, read: () => manifestStamp(ports, manifestPath) });
  const before = next && await stamp();
  const held = snapshots.get(ports)?.get(manifestPath);
  if (next && held && held.stamp === before) {
    next.set(manifestPath, held);
    return held.identity;
  }
  const raw: Record<string, unknown> = JSON.parse(await readForIdentity({ ports, subject, read: () => ports.filesystem.readFile(manifestPath, 'utf8') }));
  const identity = readPluginIdentity({ manifest: raw, name: root.localId, namespace: resolveAgentPluginLifecycleNamespace({ value: raw, extensionNamespace: ports.extensionNamespace }, { legacyIdentity: ports.legacyIdentity }) });
  const parsed: InstalledIdentity = { ...identity, localId: root.localId, family: 'agent-plugin', version: typeof raw.version === 'string' ? raw.version : null, enabled: false };
  if (next && before && before === await stamp()) next.set(manifestPath, { stamp: before, identity: parsed });
  return parsed;
}

/** One installed revision's identity, or undefined for a package that is settled damage. */
async function readInstalledIdentity({ ports, workspaceRoot, root }: {
  ports: AgentPluginLifecyclePorts;
  workspaceRoot: string;
  root: InstalledPackageRoot;
}, next?: Snapshot): Promise<InstalledIdentity | undefined> {
  const manifestPath = path.join(root.packageRoot, 'plugin.json');
  const subject = `Plugin '${root.localId}': its installed plugin.json`;
  await readForIdentity({ ports, subject, read: () =>
    createPersistentStateModule(ports).assertOwnedPath({ workspaceRoot, entryPath: path.relative(workspaceRoot, manifestPath) }) });
  try {
    return await readManifestIdentity({ ports, root, manifestPath, subject }, next);
  } catch (error) {
    if (error instanceof AgentPluginInstallError) throw error;
    // A damaged unrelated install must not block fresh installs or bundled seeding.
    ports.onEvent?.({ event: 'agent-plugin-identity-warning', message: `Plugin '${root.localId}': installed identity manifest is unreadable or invalid; omitted from identity admission.` });
    return undefined;
  }
}

/** Publisher ids are metadata, so every installed revision is checked. The workspace identity
 * lock serializes publications under different local names that could claim the same id. The
 * list is complete or this throws, so a caller may keep it. */
export async function readInstalledIdentities({ ports, workspaceRoot }: {
  ports: AgentPluginLifecyclePorts;
  workspaceRoot: string;
}, next?: Snapshot): Promise<InstalledIdentity[]> {
  // Installed roots are canonical paths; compare against the same root even when the host
  // supplied an OS alias (macOS /var -> /private/var). Containment still rejects escaped links.
  workspaceRoot = await ports.filesystem.realpath(workspaceRoot);
  const installed: InstalledIdentity[] = [];
  const roots = await readForIdentity({ ports, subject: 'The installed plugin folders', read: () =>
    listInstalledPackageRoots({ ports, workspaceRoot }, { strict: true }) });
  for (const root of roots) {
    const identity = await readInstalledIdentity({ ports, workspaceRoot, root }, next);
    if (identity) installed.push(identity);
  }
  return installed;
}
