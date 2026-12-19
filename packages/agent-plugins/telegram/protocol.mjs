const origin = 'https://api.telegram.org';
const botToken = /^[1-9]\d{0,15}:[\w-]{20,100}$/u;

class BotRequestError extends Error {
  constructor(message, disposition = 'uncertain') {
    super(message);
    this.disposition = disposition;
  }
}

function rejected(status) {
  // A conflict can mean another process owns the polling lease.
  if (status === 409) return new BotRequestError('The bot is already being polled.');
  // The provider confirms it did not attempt a rate-limited send.
  if (status === 429) return new BotRequestError('The bot is rate limited.', 'confirmed-no-effect');
  // Other client errors mean the provider rejected the credential or input.
  if (status >= 400 && status < 500) return new BotRequestError('The bot rejected the request.', 'permanent-failure');
  return new BotRequestError('The bot is unavailable.');
}

export async function requestBot({ credential, method, body = {}, timeoutMs = 6_000, signal, fetch }) {
  // The token occupies a URL path segment and must match the provider's format.
  if (!botToken.test(credential)) throw new BotRequestError('A valid bot token is required.', 'permanent-failure');
  const timeout = AbortSignal.timeout(timeoutMs);
  const request = body instanceof FormData
    ? { body } // Let fetch write the multipart boundary.
    : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } };
  const response = await fetch(`${origin}/bot${credential}/${method}`, {
    ...request, method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).catch(() => {
    // A fetch failure can include the credential in its URL.
    throw new BotRequestError('The bot is unavailable.');
  });
  // Failure to release an errored response stream should not replace its status.
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw rejected(response.status);
  }
  const payload = await response.json().catch(() => undefined);
  // An HTTP success alone does not confirm that the provider accepted the call.
  if (payload?.ok !== true) throw new BotRequestError('The bot returned an invalid response.');
  return payload.result;
}

export function deliveryFailure(error) {
  // Transport and malformed-receipt failures cannot confirm whether a send happened.
  return { kind: error instanceof BotRequestError ? error.disposition : 'uncertain' };
}

export function fileUrl({ credential, path }) {
  return `${origin}/file/bot${credential}/${path}`;
}
