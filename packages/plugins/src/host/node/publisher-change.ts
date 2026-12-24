import { constants } from 'node:fs';
import { open, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { PluginPublisherChange } from '@jini-ai/core/contracts/site/host-node';
import { readAtMost, readNoFollowFlags } from './open-flags.js';

const MAX_PUBLISHER_LENGTH = 160;
const MAX_RECEIPT_BYTES = 4096;

function publisherName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.trim();
  return name.length > 0 && name.length <= MAX_PUBLISHER_LENGTH ? name : undefined;
}

/** Prefer a declared provenance publisher. A legacy identity cannot name an earlier publisher. */
export function readDeclaredPublisher({ manifest, qualifiedId }: { manifest: { readonly provenance?: { readonly publisher?: unknown } | null }; qualifiedId: string }): string | undefined {
  return publisherName(manifest.provenance?.publisher) ?? (qualifiedId.startsWith('unknown/') ? undefined : qualifiedId.split('/')[0]);
}

export function comparePublishers(previousPublisher: string | undefined, newPublisher: string | undefined): PluginPublisherChange | undefined {
  if (!previousPublisher || !newPublisher || previousPublisher === newPublisher) return undefined;
  return { previousPublisher, newPublisher };
}

function receiptPath(slot: string, version: string): string {
  return path.join(slot, `.publisher-change-${version}.json`);
}

/** Retiring previous versions removes their manifests. Keep the notice beside the version so
 * a later activation can report it without including host metadata in the package bytes. */
export async function publishPublisherChange({ slot, version, staging, change }: {
  slot: string; version: string; staging: string; change: PluginPublisherChange | undefined;
}): Promise<void> {
  const live = receiptPath(slot, version);
  if (!change) {
    await rm(live, { force: true });
    return;
  }
  const staged = receiptPath(staging, version);
  await writeFile(staged, JSON.stringify(change), { flag: 'wx' });
  await rename(staged, live);
}

async function readReceipt(file: string): Promise<unknown> {
  const handle = await open(file, readNoFollowFlags({ constants }) | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_RECEIPT_BYTES) return undefined;
    return JSON.parse((await readAtMost({ handle, maxBytes: MAX_RECEIPT_BYTES + 1 })).toString('utf8'));
  } finally {
    await handle.close();
  }
}

/** Receipts are advisory. Ignore missing or damaged metadata and receipts for another publisher. */
export async function readPublisherChange({ slot, version, publisher }: {
  slot: string; version: string; publisher: string | undefined;
}): Promise<PluginPublisherChange | undefined> {
  if (publisher === undefined) return undefined;
  const receipt = await readReceipt(receiptPath(slot, version)).catch(() => undefined) as Partial<PluginPublisherChange> | undefined;
  if (receipt?.newPublisher !== publisher) return undefined;
  return comparePublishers(publisherName(receipt.previousPublisher), publisher);
}
