import { isNonArrayRecord } from '@jini-ai/core/records';
import type { MediaHttpDeps } from './media.js';

type Run = { appId: string; runId: string };

/** Set this ownerRef at generation from the authenticated host context. Keep task.id as the ref. */
export function generatedMediaOwnerRef({ appId, runId }: Run): string {
  if (!appId.trim() || !runId.trim()) throw new TypeError('Generated media needs an app and run.');
  return JSON.stringify(['generated-media', appId, runId]);
}

const taskId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;

function decodeOutput(value: unknown) {
  const file = { value };
  if (!isNonArrayRecord(file) || typeof file.value.dataUrl !== 'string') return null;
  const header = /^data:((?:image|audio|video)\/[a-z0-9.+-]+);base64,/u.exec(file.value.dataUrl);
  if (!header) return null;
  const data = file.value.dataUrl.slice(header[0].length);
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length || bytes.toString('base64') !== data) return null;
  return { bytes, contentType: header[1]! };
}

/** Read only the generator's inline output. Supply app and run from the authenticated host context. */
export async function readGeneratedMedia(
  { appId, runId, ref, signal }: Run & { ref: string; signal: AbortSignal },
  { taskStore }: { taskStore: Pick<MediaHttpDeps['taskStore'], 'get'> },
) {
  signal.throwIfAborted();
  if (typeof ref !== 'string' || !taskId.test(ref)) return null;
  const owner = generatedMediaOwnerRef({ appId, runId });
  const task = await taskStore.get({ id: ref });
  signal.throwIfAborted();
  if (task?.id !== ref || task.ownerRef !== owner || task.status !== 'done') return null;
  return decodeOutput(task.file);
}
