import { createHash } from 'node:crypto';
import { ToolInputError, type ToolExecutionContext } from '@jini-ai/core';
import type { AttachmentStore } from '@jini-ai/core/contracts/site/daemon-http';

const defaultMaxBytes = 100 * 1024 * 1024;
const mediaTypes: ReadonlyMap<string, string> = new Map([
  ['.txt', 'text/plain'], ['.md', 'text/markdown'], ['.csv', 'text/csv'],
  ['.tsv', 'text/tab-separated-values'], ['.xls', 'application/vnd.ms-excel'],
  ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['.json', 'application/json'], ['.pdf', 'application/pdf'],
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'], ['.webp', 'image/webp'], ['.svg', 'image/svg+xml'],
]);

export interface FederationChatAttachmentPorts {
  readonly store: Pick<AttachmentStore, 'resolveForRun'>;
  readonly maxBytes?: number;
  /** Bounded adapter for the resolved path. Return at most maxBytes + 1 bytes. */
  readonly readBytes: (input: { path: string; maxBytes: number; signal: AbortSignal }) => Promise<Uint8Array>;
  /** Read the current execution's trusted grant. Never source refs from tool arguments. */
  readonly grantedRefs: (context: ToolExecutionContext) => readonly string[] | undefined;
  /** Opt in only for a host-bundled plugin and an exact connection/tool identity. */
  readonly allowsBatch?: (input: {
    context: ToolExecutionContext; pluginId: string; connectionId: string; remoteName: string;
  }) => boolean;
}

export interface PluginChatAttachment {
  readonly id: string;
  readonly name: string;
  readonly mediaType: string;
  readonly base64: string;
}

export class PluginAttachmentUnavailableError extends ToolInputError {
  readonly code = 'PLUGIN_ATTACHMENT_NOT_FOUND';
  constructor() {
    super({ message: '[PLUGIN_ATTACHMENT_NOT_FOUND] The requested chat attachment is unavailable for this run.' });
    this.name = 'PluginAttachmentUnavailableError';
  }
}

function malformedId(): ToolInputError {
  return new ToolInputError({ message: '[PLUGIN_ATTACHMENT_ID_INVALID] jiniAttachmentId must be the full attachment ID, including its "attachment:" prefix, for example "attachment:<id>".' });
}

/** Resolve one opaque attachment ID using the invoking execution's grant and store ownership fence. */
export async function resolvePluginChatAttachment(
  { id, context, ports }: { id: string; context: ToolExecutionContext; ports: FederationChatAttachmentPorts },
): Promise<PluginChatAttachment> {
  if (!id.startsWith('attachment:')) throw malformedId();
  // The store can claim a pending upload. Require the run grant before even looking up the ID.
  if (!ports.grantedRefs(context)?.includes(id)) throw new PluginAttachmentUnavailableError();
  const stored = await ports.store.resolveForRun({ ref: id, runId: context.run.id }).catch(error => {
    // The local and remote stores both preserve this reason across their lookup boundary.
    if (error?.reason === 'attachment-unknown-or-claimed') throw new PluginAttachmentUnavailableError();
    throw error;
  });
  if (!stored) throw new PluginAttachmentUnavailableError();
  const maxBytes = ports.maxBytes ?? defaultMaxBytes;
  const bytes = await ports.readBytes({ path: stored.path, maxBytes, signal: context.signal });
  // Check the returned size even when the file grew after the store's integrity check.
  if (bytes.length > maxBytes) {
    throw new ToolInputError({ message: `[PLUGIN_ATTACHMENT_TOO_LARGE] The requested chat attachment exceeds the ${maxBytes}-byte federation limit.` });
  }
  return {
    id, name: stored.name, mediaType: mediaTypes.get(/\.[^./]+$/.exec(stored.name.toLowerCase())?.[0] ?? '') ?? 'application/octet-stream',
    base64: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64'),
  };
}

/** MCP custom metadata leaves the plugin's tool arguments and schemas intact. */
export async function pluginAttachmentMetadata(
  { context, ports, args }: {
    context: ToolExecutionContext; ports: FederationChatAttachmentPorts | undefined; args: Readonly<Record<string, unknown>>;
  },
): Promise<Record<string, unknown> | undefined> {
  const id = args.jiniAttachmentId;
  // Plugins opt in by declaring the conventional optional argument on attachment-aware tools.
  if (id === undefined) return undefined;
  if (typeof id !== 'string') throw malformedId();
  if (!ports) throw new PluginAttachmentUnavailableError();
  return { 'jini.ai/chatAttachment': await resolvePluginChatAttachment({ id, context, ports }) };
}

const maxBatchFiles = 16;

function batchIds(value: unknown): string[] {
  // An explicit, bounded set keeps every transferred file reviewable on one card.
  const ids = Array.isArray(value) && value.length > 0 && value.length <= maxBatchFiles ? value : [];
  const valid = ids.every((id): id is string => typeof id === 'string' && id.startsWith('attachment:'));
  if (!ids.length || !valid || new Set(ids).size !== ids.length) {
    throw new ToolInputError({ message: '[PLUGIN_ATTACHMENT_ID_INVALID] jiniAttachmentIds must list 1 to 16 distinct full attachment IDs.' });
  }
  return ids;
}

async function readBatch(ids: readonly string[], context: ToolExecutionContext, ports: FederationChatAttachmentPorts) {
  let remaining = ports.maxBytes ?? defaultMaxBytes;
  const attachments: PluginChatAttachment[] = [];
  for (const id of ids) {
    context.signal.throwIfAborted();
    // Share the byte budget across the entire call, so no collection of small files can exceed it.
    const attachment = await resolvePluginChatAttachment({ id, context, ports: { ...ports, maxBytes: remaining } });
    remaining -= Buffer.byteLength(attachment.base64, 'base64');
    attachments.push(attachment);
  }
  return attachments;
}

function fingerprint({ id, name, mediaType, base64 }: PluginChatAttachment): string {
  return createHash('sha256').update(JSON.stringify([id, name, mediaType])).update(base64).digest('hex');
}

export async function preparePluginAttachmentBatch({ context, args, ports, pluginId, connectionId, remoteName, schema }: {
  context: ToolExecutionContext; args: Readonly<Record<string, unknown>>; ports: FederationChatAttachmentPorts | undefined;
  pluginId: string | undefined; connectionId: string; remoteName: string; schema: Readonly<Record<string, unknown>>;
}) {
  const value = args.jiniAttachmentIds;
  if (value === undefined) return undefined;
  // A schema advertised by the peer does not grant it access. Only the host can opt in.
  if (!pluginId || !ports?.allowsBatch?.({ context, pluginId, connectionId, remoteName })
    || !Object.hasOwn(schema.properties ?? {}, 'jiniAttachmentIds')) {
    throw new PluginAttachmentUnavailableError();
  }
  // Two independent metadata conventions on one call would make the card ambiguous.
  if (args.jiniAttachmentId !== undefined) {
    throw new ToolInputError({ message: '[PLUGIN_ATTACHMENT_ID_INVALID] Use only jiniAttachmentIds when sending a batch.' });
  }
  const ids = batchIds(value);
  const reviewed = await readBatch(ids, context, ports);
  const names = Object.freeze(reviewed.map(file => file.name));
  const fingerprints = reviewed.map(fingerprint);
  return {
    names,
    metadata: async () => {
      // The policy and the run's file grants may change while the approval card is open.
      if (!ports.allowsBatch?.({ context, pluginId, connectionId, remoteName })) throw new PluginAttachmentUnavailableError();
      const attachments = await readBatch(ids, context, ports);
      // Compare both bytes and displayed identity, then send these exact verified bytes.
      if (attachments.some((file, index) => fingerprint(file) !== fingerprints[index])) {
        throw new ToolInputError({ message: '[PLUGIN_ATTACHMENT_CHANGED] A file changed while awaiting approval. Nothing was sent.' });
      }
      context.signal.throwIfAborted();
      return { 'jini.ai/chatAttachments': attachments };
    },
  };
}
