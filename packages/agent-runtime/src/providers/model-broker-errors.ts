import { statusForError, type ServerApiError } from '@jini-ai/core/contracts/server';

const errors = {
  request: { code: 'BAD_REQUEST', message: 'Send a bounded native streaming model request matching the authorized model' },
  query: { code: 'BAD_REQUEST', message: 'The native model route does not accept routing or credential parameters' },
  media: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Send uncompressed application/json to the model broker' },
  requestSize: { code: 'PAYLOAD_TOO_LARGE', message: 'The native model request exceeds the broker byte limit' },
  denied: { code: 'FORBIDDEN', message: 'The model grant does not authorize this request or is no longer active' },
  route: { code: 'NOT_FOUND', message: 'The provider route is not a supported native streaming route' },
  endpoint: { code: 'UPSTREAM_UNAVAILABLE', message: 'The configured model origin did not resolve to a public HTTPS endpoint' },
  key: { code: 'SERVICE_UNAVAILABLE', message: 'The model binding has no usable server credential' },
  intent: { code: 'SERVICE_UNAVAILABLE', message: 'Model request intent could not be recorded' },
  duplicate: { code: 'CONFLICT', message: 'This server request identifier already has a recorded intent' },
  completion: { code: 'SERVICE_UNAVAILABLE', message: 'Model completion could not be recorded' },
  transport: { code: 'UPSTREAM_UNAVAILABLE', message: 'The model provider did not return a usable event stream' },
  stream: { code: 'UPSTREAM_UNAVAILABLE', message: 'The model provider stream did not end with a valid native terminal sequence' },
  limit: { code: 'UPSTREAM_UNAVAILABLE', message: 'The provider stream exceeded the broker frame or response limit' },
  deadline: { code: 'UPSTREAM_UNAVAILABLE', message: 'The model request exceeded its broker deadline' },
  idle: { code: 'UPSTREAM_UNAVAILABLE', message: 'The model provider stream exceeded its idle deadline' },
  disconnect: { code: 'BAD_REQUEST', message: 'The model client disconnected before the stream finished' },
} as const satisfies Record<string, ServerApiError>;

export class BrokerRefusal extends Error {
  readonly apiError: ServerApiError;
  readonly reason: keyof typeof errors;

  constructor({ reason }: { reason: keyof typeof errors }, options: ErrorOptions = {}) {
    const apiError = errors[reason];
    super(apiError.message, options);
    this.apiError = apiError;
    this.reason = reason;
  }
}

/** Causes may contain upstream bodies or credentials. Keep them off the response and stream. */
export function publicRefusal({ error, fallback }: { error: unknown; fallback: keyof typeof errors }): BrokerRefusal {
  return new BrokerRefusal({ reason: error instanceof BrokerRefusal ? error.reason : fallback });
}

export function brokerErrorResponse({ error }: { error: BrokerRefusal }): Response {
  return Response.json({ error: error.apiError }, {
    status: statusForError({ error: error.apiError }),
    headers: { 'cache-control': 'no-store' },
  });
}
