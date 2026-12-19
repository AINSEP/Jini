import { fileUrl } from './protocol.mjs';
import { isVoiceId } from './updates.mjs';

const byteLimit = 2 * 1024 * 1024;
const mediaTypes = new Map([
  ['ogg', 'audio/ogg'], ['oga', 'audio/ogg'], ['opus', 'audio/ogg'], ['mp3', 'audio/mpeg'],
  ['m4a', 'audio/mp4'], ['mp4', 'audio/mp4'], ['wav', 'audio/wav'], ['webm', 'audio/webm'],
]);
const safePath = /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.[A-Za-z0-9]+$/u;

function audioFile(file) {
  const path = file?.file_path;
  // The path becomes part of a credential-bearing URL. Limit it to relative media paths.
  if (typeof path !== 'string' || path.length > 256 || !safePath.test(path)) {
    throw new Error('The voice note has an unsupported path.');
  }
  const mime = mediaTypes.get(path.split('.').at(-1).toLowerCase());
  // Reject unsupported files before downloading; enforce the actual byte limit below.
  if (!mime || file.file_size > byteLimit) throw new Error('The voice note has an unsupported format or size.');
  return { path, mime };
}

async function encodeAudio(response) {
  // Refuse failed or explicitly oversized responses without consuming their bodies.
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > byteLimit) {
    await response.body?.cancel().catch(() => {});
    throw new Error('The voice note is unavailable or too large.');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size).toString('base64');
      size += value.byteLength;
      // The upstream can omit or misstate Content-Length.
      if (size > byteLimit) throw new Error('The voice note is too large.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function loadAudio({ mediaId, credential, signal, fetch, call }) {
  // Limit file identifiers before issuing a metadata request.
  if (!isVoiceId(mediaId)) throw new Error('Invalid voice note identifier.');
  const file = await call({ method: 'getFile', signal, body: { file_id: mediaId } });
  const { path, mime } = audioFile(file);
  const timeout = AbortSignal.timeout(8_000);
  const response = await fetch(fileUrl({ credential, path }), {
    redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).catch(() => {
    // Network errors can contain the credential-bearing download URL.
    throw new Error('Could not download the voice note.');
  });
  return { mime, base64: await encodeAudio(response) };
}
