export const graph = 'https://graph.facebook.com/v27.0';
export const accountId = /^[1-9]\d{0,30}$/u;
export const recipientId = /^[1-9]\d{3,19}$/u;
export const messageId = /^wamid\.[A-Za-z0-9_+/=-]{1,122}$/u;

const credentialFields = {
  phoneNumberId: accountId,
  accessToken: /^[\w.-]{20,2048}$/u,
  appSecret: /^[a-f\d]{32}$/iu,
  verifyToken: /^[\w.-]{32,128}$/u,
};

export function readCredential(value) {
  let config;
  try {
    config = JSON.parse(value);
  } catch {
    // Parsing errors can contain fragments of the credential.
    throw new Error('Invalid channel credentials.');
  }
  for (const [key, pattern] of Object.entries(credentialFields)) {
    const field = config?.[key];
    // Reject coercion to keep objects and numeric credentials out of request construction.
    if (typeof field !== 'string' || !pattern.test(field)) throw new Error('Invalid channel credentials.');
  }
  return config;
}

export function authorizedRequest({ accessToken, signal, timeout }) {
  const deadline = AbortSignal.timeout(timeout);
  return {
    headers: { authorization: 'Bearer ' + accessToken },
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  };
}

export async function closeBody(response) {
  await response.body?.cancel().catch(() => {});
}
