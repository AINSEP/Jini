import { sendApiError } from '@jini-ai/http-kit';
import { createApiError, decodeApiError } from '@jini-ai/protocol';
import { expect, it } from 'vitest';

it('preserves a structured server refusal across the JSON transport and client decoder', async () => {
  const message = 'The document changed. Reload it before saving again.';
  const details = { field: 'revision', current: 42 };
  const requestId = 'request-42';
  const error = createApiError({ code: 'CONFLICT', message }, { details, requestId, retryable: false });
  const responses: Response[] = [];

  sendApiError({
    res: {
      status: status => ({
        json: body => responses.push(Response.json(body, { status })),
      }),
    },
    status: 409,
    error,
  });

  expect(responses).toHaveLength(1);
  const response = responses[0]!;
  expect(response.status).toBe(409);
  expect(decodeApiError({ body: await response.json() })).toEqual({
    code: 'CONFLICT',
    message,
    details,
    requestId,
    retryable: false,
  });
});
