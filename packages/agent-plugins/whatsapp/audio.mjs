import { accountId, authorizedRequest, closeBody, graph } from './api.mjs';

const maxAudioBytes = 2 * 1024 * 1024;
const maxMetadataBytes = 8192;
const audioTypes = new Set(['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/amr', 'audio/webm']);

async function collect(reader, limit) {
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      // Enforce the byte limit even when transfer size is unknown or understated.
      if (size > limit) throw new Error('Voice note exceeds the byte limit.');
      chunks.push(value);
    }
  } finally {
    // Cleanup must preserve the read outcome even if the provider fails to cancel.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function readBounded({ response, limit }) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    return closeBody(response).then(() => { throw new Error('Voice note is unavailable or too large.'); });
  }
  return collect(response.body.getReader(), limit);
}

function downloadMetadata({ id, mime_type: contentType, file_size: size, url }, mediaId) {
  const mime = typeof contentType === 'string' && contentType.split(';', 1)[0].trim().toLowerCase();
  const bytes = Number(size);
  // Validate provider metadata independently before fetching with a bearer credential.
  if (String(id) !== mediaId || !audioTypes.has(mime) || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > maxAudioBytes) {
    throw new Error('Unsupported voice note format or size.');
  }
  return { mime, url };
}

function downloadTarget(url) {
  if (typeof url !== 'string' || url.length > 4096 || !URL.canParse(url)) throw new Error('Unexpected voice note download URL.');
  const target = new URL(url);
  // Only this provider CDN path is allowed to receive the authorization header.
  if (target.origin !== 'https://lookaside.fbsbx.com' || target.pathname !== '/whatsapp_business/attachments/'
      || target.username || target.password || target.hash) {
    throw new Error('Unexpected voice note download URL.');
  }
  return target;
}

async function retrieve(fetch, url, options) {
  try {
    return await fetch(url, options);
  } catch {
    // A networking error may expose a signed media URL.
    throw new Error('Could not retrieve the voice note.');
  }
}

function parseMetadata(bytes) {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    // Malformed JSON diagnostics can echo a bearer-bearing download URL.
    throw new Error('Invalid voice note metadata.');
  }
}

export async function fetchAudio({ config, fetch, mediaId, signal }) {
  if (typeof mediaId !== 'string' || !accountId.test(mediaId)) throw new Error('Invalid voice note ID.');
  const options = authorizedRequest({ accessToken: config.accessToken, signal, timeout: 12_000 });
  const response = await retrieve(fetch, graph + '/' + mediaId + '?phone_number_id=' + config.phoneNumberId, options);
  const metadata = parseMetadata(await readBounded({ response, limit: maxMetadataBytes }));
  const { mime, url } = downloadMetadata(metadata ?? {}, mediaId);
  const media = await retrieve(fetch, downloadTarget(url), options);
  const bytes = await readBounded({ response: media, limit: maxAudioBytes });
  return { mime, base64: bytes.toString('base64') };
}
