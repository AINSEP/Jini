import { accountId, authorizedRequest, closeBody, graph, messageId, recipientId } from './api.mjs';
import { fetchAudio } from './audio.mjs';

const permanent = { kind: 'permanent-failure' };
const uncertain = { kind: 'uncertain' };
const rateLimited = { kind: 'confirmed-no-effect' };
const permanentStatuses = new Set([400, 401, 403, 404]);
const allowedTypes = new Set(['application/pdf', 'text/csv', 'image/png']);

function validPeer(peer) {
  return typeof peer?.chatId === 'string' && recipientId.test(peer.chatId) && peer.userId === peer.chatId;
}

function validText(text) {
  return typeof text === 'string' && text.length <= 4096 && text.trim().length > 0;
}

function validFileContent(base64) {
  return typeof base64 === 'string' && base64.length <= 350_000 && /^[A-Za-z0-9+/]+={0,2}$/u.test(base64);
}

function validAttachment(attachment) {
  return typeof attachment?.name === 'string' && /^[^/\\\x00-\x1f]{1,120}$/u.test(attachment.name)
    && allowedTypes.has(attachment.mime) && validFileContent(attachment.base64);
}

function uploadBody({ mime, name, base64 }) {
  // The provider accepts CSV as text/plain. Keep the original file name and contents.
  const type = mime === 'text/csv' ? 'text/plain' : mime;
  const form = new FormData();
  form.set('messaging_product', 'whatsapp');
  form.set('type', type);
  form.set('file', new Blob([Buffer.from(base64, 'base64')], { type }), name);
  return form;
}

function fileMessage({ mime, name }, id) {
  // The API expects separate message shapes for media and documents.
  return mime === 'image/png'
    ? { type: 'image', image: { id, caption: name } }
    : { type: 'document', document: { id, filename: name } };
}

function makeRequest({ config, fetch }) {
  return function request({ path, signal, body }) {
    const options = authorizedRequest({ accessToken: config.accessToken, signal, timeout: 8000 });
    // Let fetch generate the multipart boundary. JSON requests supply their own media type.
    if (body instanceof FormData) {
      return fetch(graph + '/' + config.phoneNumberId + path, { ...options, method: 'POST', body });
    }
    if (body === undefined) return fetch(graph + '/' + config.phoneNumberId + path, options);
    options.headers['content-type'] = 'application/json';
    return fetch(graph + '/' + config.phoneNumberId + path, { ...options, method: 'POST', body: JSON.stringify(body) });
  };
}

async function verifiedAccount({ request, config, signal }) {
  try {
    const response = await request({ path: '?fields=display_phone_number', signal });
    // Error bodies are untrusted and unnecessary for validating the account.
    if (!response.ok) await closeBody(response);
    else {
      const { id, display_phone_number: label } = await response.json();
      if (id === config.phoneNumberId && typeof label === 'string' && /^\+?[\d ()-]{4,32}$/u.test(label)) {
        return { id, label };
      }
    }
  } catch {
    // Provider response details may include credentials.
  }
  throw new Error('Could not verify the business number.');
}

async function deliveryResult(response) {
  if (response.ok) {
    const result = await response.json();
    const id = result.messages?.[0]?.id;
    // A success status alone does not confirm the provider accepted the message.
    if (result.messaging_product === 'whatsapp' && typeof id === 'string' && messageId.test(id)) {
      return { kind: 'delivered', messageId: id, confirmation: 'accepted' };
    }
    return uncertain;
  }
  await closeBody(response);
  // A rejected request can be retried only if its disposition is known.
  if (response.status === 429) return rateLimited;
  return permanentStatuses.has(response.status) ? permanent : uncertain;
}

async function send({ request, peer, signal, content }) {
  try {
    return await deliveryResult(await request({ path: '/messages', signal, body: {
      ...content, messaging_product: 'whatsapp', recipient_type: 'individual', to: peer.chatId,
    } }));
  } catch (error) {
    // A dropped or malformed response may follow an already accepted send.
    let errorClass = 'Error';
    try {
      const name = error?.name;
      if (['AbortError', 'TimeoutError', 'TypeError', 'SyntaxError'].includes(name)) errorClass = name;
    } catch {
      // A thrown value can have an unreadable name. Delivery is still uncertain.
    }
    return { kind: 'uncertain', errorClass };
  }
}

async function sendAttachment({ request, peer, attachment, signal }) {
  try {
    const response = await request({ path: '/media', signal, body: uploadBody(attachment) });
    if (!response.ok) {
      await closeBody(response);
      // An unsuccessful upload precedes the message send.
      return response.status === 429 ? rateLimited : permanent;
    }
    const { id } = await response.json();
    // Refuse to use an incomplete upload receipt as a message reference.
    if (typeof id !== 'string' || !accountId.test(id)) return permanent;
    return send({ request, peer, signal, content: fileMessage(attachment, id) });
  } catch {
    return uncertain;
  }
}

export function createChannel({ config, fetch = globalThis.fetch }) {
  const request = makeRequest({ config, fetch });
  return {
    inspect: ({ signal } = {}) => verifiedAccount({ request, config, signal }),
    deliver({ peer, text, signal }) {
      // Text delivery is constrained to the private recipient authorized by the host.
      if (!validPeer(peer) || !validText(text)) return permanent;
      return send({ request, peer, signal, content: { type: 'text', text: { preview_url: false, body: text } } });
    },
    attach({ peer, attachment, signal }) {
      // Validate the attachment and recipient before contacting the upload endpoint.
      if (!validPeer(peer) || !validAttachment(attachment)) return permanent;
      return sendAttachment({ request, peer, attachment, signal });
    },
    loadAudio: ({ mediaId, signal }) => fetchAudio({ config, fetch, mediaId, signal }),
  };
}
