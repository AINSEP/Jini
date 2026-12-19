import { fromHttpResponse, fromThrown, type FailureRecord } from '@jini-ai/core/redaction';

/** Keep existing short adapter messages while exposing the longer scrubbed evidence. */
function tagged(message: string, failure: FailureRecord, limit: number) {
  const text = failure.vendorMessage ?? '';
  const excerpt = text.length > limit ? text.slice(0, limit - 1) + '…' : text;
  return Object.assign(new Error(excerpt ? `${message}: ${excerpt}` : message), { code: failure.code, failure });
}

export async function vendorHttpError(response: Response, tag: string) {
  const failure = await fromHttpResponse({ response });
  return tagged(`${tag} ${response.status}`, failure, 240);
}

export function vendorBodyError(tag: string, message: string, code = 'INVALID_VENDOR_RESPONSE') {
  return tagged(tag, fromThrown({ error: { code, message } }), 200);
}
