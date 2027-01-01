import { createHash } from 'node:crypto';
import type { JsonObject, StreamEventHandler } from '../../json-event-stream-shared.js';

function token(value: unknown): string | undefined {
  return typeof value === 'string' && /^[\w.-]{1,256}$/.test(value) ? value : undefined;
}

function identity(item: JsonObject): string | undefined {
  if (typeof item.contentId === 'string' && /^(?:sha256:[a-f0-9]{64}|file:[\w.-]{1,256})$/.test(item.contentId)) {
    return item.contentId;
  }
  const file = token(item.fileId ?? item.file_id);
  if (file) return 'file:' + file;
  if (typeof item.result !== 'string') return undefined;
  const data = item.result.replace(/^data:image\/[\w.+-]+;base64,/, '');
  if (!data || /[^a-zA-Z0-9+/=]/.test(data)) return undefined;
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length || bytes.toString('base64') !== data) return undefined;
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex');
}

// Strip provider fields before app-server frames enter the line stream as well as at exec ingestion.
export function imageReceipt(item: JsonObject) {
  if (item.status !== undefined && item.status !== 'completed') return undefined;
  const id = token(item.id);
  const contentId = identity(item);
  if (!id || !contentId) return undefined;
  return { type: 'generated_image', id, origin: 'codex', status: 'completed', contentId } as const;
}

export function handleImageItem({ item, frame, state, onEvent }: {
  item: JsonObject; frame: unknown; state: { images?: Set<string> }; onEvent: StreamEventHandler;
}): boolean {
  if (item.type !== 'image_generation' && item.type !== 'image_generation_call') return false;
  if (frame !== 'item.completed') return true;
  const receipt = imageReceipt(item);
  const seen = state.images ??= new Set();
  if (receipt && !seen.has(receipt.id)) {
    seen.add(receipt.id);
    onEvent(receipt);
  }
  return true;
}
