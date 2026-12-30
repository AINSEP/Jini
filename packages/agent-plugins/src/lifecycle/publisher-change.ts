import path from 'node:path';
import type { InstalledAgentPlugin } from '@jini-ai/core/contracts/site/agent-plugins-lifecycle';
import type { PluginPublisherChange } from '@jini-ai/core/contracts/site/host-node';
import { authorName, declaredPublisher, findAgentPluginPublisherChange, publisherName, type Publishable } from '../core/publisher-compare.js';
import { listInstalledPackageRoots } from './installed-package-roots.js';
import type { AgentPluginLifecyclePorts } from './ports.js';

/**
 * @file The notice shown when a plugin is replaced by one from another publisher. It only informs:
 * admission is decided elsewhere. The previous revision is retired on replacement, so the notice is
 * kept in a receipt beside the new one, for activation to report later.
 */

const MAX_RECEIPT_BYTES = 4096;

/** A file beside the revision's directory: never part of the package bytes, never listed as one. */
export function publisherReceiptPath(
  { packagesDir, archiveDigest }: { readonly packagesDir: string; readonly archiveDigest: string },
  _optional: Record<string, never> = {},
): string {
  return path.join(packagesDir, `.publisher-change-${archiveDigest}.json`);
}

/** What publishing `candidate` should record: `keep` when these exact bytes are already installed
 * (their receipt stands), otherwise the change against the installed revisions, if any.
 * A revision that cannot be read gives no notice and never blocks the install.
 * @complexity O(n) manifest reads for n installed revisions of this plugin. */
export async function decidePublisherNotice(
  { ports, workspaceRoot, candidate, index }: {
    readonly ports: AgentPluginLifecyclePorts; readonly workspaceRoot: string; readonly candidate: InstalledAgentPlugin;
    readonly index: (required: { packageRoot: string; archiveDigest: string }) => Promise<InstalledAgentPlugin>;
  },
  _optional: Record<string, never> = {},
): Promise<{ readonly keep: true } | { readonly keep: false; readonly change: PluginPublisherChange | undefined }> {
  const previous: InstalledAgentPlugin[] = [];
  for (const root of await listInstalledPackageRoots({ ports, workspaceRoot }, { pluginId: candidate.pluginId })) {
    if (root.archiveDigest === candidate.archiveDigest) return { keep: true };
    try { previous.push(await index(root)); }
    catch (error) { ports.onEvent?.({ event: 'agent-plugin-identity-warning', message: `Plugin '${candidate.pluginId}': an installed revision could not be read (${faultCode(error)}), so its publisher was not compared.` }); }
  }
  return { keep: false, change: findAgentPluginPublisherChange({ previous, next: candidate }) };
}

/** Writes the receipt, or removes a stale one when there is nothing to report. */
export async function writePublisherReceipt(
  { ports, packagesDir, archiveDigest, change }: {
    readonly ports: AgentPluginLifecyclePorts; readonly packagesDir: string; readonly archiveDigest: string; readonly change: PluginPublisherChange | undefined;
  },
  _optional: Record<string, never> = {},
): Promise<void> {
  const live = publisherReceiptPath({ packagesDir, archiveDigest });
  if (!change) {
    await ports.filesystem.rm(live, { force: true });
    return;
  }
  const staged = `${live}.${ports.ids.newId()}`;
  const handle = await ports.filesystem.open(staged, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(change)); }
  finally { await handle.close(); }
  await ports.filesystem.rename(staged, live);
}

/** A file system or parser fault by its code or class only, never its message (it can hold paths). */
function faultCode(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.name : typeof error);
}

/** A receipt's two names, when its new publisher is the one `plugin` actually names. @complexity O(1). */
function receiptChange(receipt: Partial<PluginPublisherChange>, plugin: Publishable): PluginPublisherChange | undefined {
  const previousPublisher = publisherName(receipt.previousPublisher);
  const newPublisher = publisherName(receipt.newPublisher);
  const current = newPublisher !== undefined && (newPublisher === declaredPublisher(plugin) || newPublisher === authorName(plugin));
  return previousPublisher && current ? { previousPublisher, newPublisher } : undefined;
}

/** The recorded notice for one installed revision. Receipts are advisory: a missing, damaged or
 * mismatched one says nothing. @complexity O(1), bounded by the receipt size cap. */
export async function readPublisherReceipt(
  { ports, packageRoot, plugin }: { readonly ports: AgentPluginLifecyclePorts; readonly packageRoot: string; readonly plugin: Publishable & { readonly archiveDigest: string } },
  _optional: Record<string, never> = {},
): Promise<PluginPublisherChange | undefined> {
  const file = publisherReceiptPath({ packagesDir: path.dirname(packageRoot), archiveDigest: plugin.archiveDigest });
  try {
    const stat = await ports.filesystem.lstat(file);
    if (!stat.isFile() || stat.size > MAX_RECEIPT_BYTES) return undefined;
    return receiptChange(JSON.parse(await ports.filesystem.readFile(file, 'utf8')) as Partial<PluginPublisherChange>, plugin);
  } catch (error) {
    const code = faultCode(error);
    if (code !== 'ENOENT') ports.onEvent?.({ event: 'agent-plugin-identity-warning', message: `A publisher change notice could not be read (${code}).` });
    return undefined;
  }
}
