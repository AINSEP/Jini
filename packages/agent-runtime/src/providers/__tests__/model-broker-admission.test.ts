import { describe, expect, it, vi } from 'vitest';
import { createModelBroker } from '../model-broker.js';
import { call, chatBody, fixture, secret } from './model-broker-fixture.js';

type Fixture = ReturnType<typeof fixture>;
type Input = ReturnType<typeof call>;

function withProviderId(input: Input, providerId: string): Input {
  return {
    ...input,
    route: { ...input.route, providerId },
    request: new Request(`https://host.example.test/api/models/${providerId}/chat/completions`, {
      method: 'POST',
      headers: input.request.headers,
      body: JSON.stringify(chatBody),
    }),
  };
}

async function expectRefusal({ f, response, status, code, message }: {
  f: Fixture; response: Response; status: number; code: string; message: string;
}): Promise<void> {
  expect(response.status).toBe(status);
  const text = await response.text();
  expect(text).not.toContain(secret);
  const body = JSON.parse(text) as { error: { code: string; message: string } };
  expect(body.error.code).toBe(code);
  expect(body.error.message).toBe(message);
  expect(f.order).toEqual([]);
  expect(f.sent).toEqual([]);
  expect(f.rows).toEqual([]);
}

describe('model broker admission', () => {
  const routeCases: Array<{ name: string; makeInput: () => Input }> = [
    { name: 'an empty provider id', makeInput: () => withProviderId(call(), '') },
    { name: 'a provider id longer than 256 characters', makeInput: () => withProviderId(call(), 'a'.repeat(257)) },
    { name: 'an unsupported suffix', makeInput: () => call(chatBody, { suffix: '/unknown' }) },
    { name: 'an oversized Google suffix', makeInput: () => call(chatBody, {
      suffix: '/v1beta/models/' + 'a'.repeat(1024) + ':streamGenerateContent',
    }) },
  ];

  it.each(routeCases)('refuses $name without authorizing', async ({ makeInput }) => {
    const f = fixture();
    const authorize = vi.spyOn(f.ports, 'authorize');
    const response = await createModelBroker(f.ports, f.limits).handle(makeInput());
    await expectRefusal({
      f, response, status: 404, code: 'NOT_FOUND', message: 'The provider route is not a supported native streaming route',
    });
    expect(authorize).not.toHaveBeenCalled();
  });

  it('refuses an authorization rejection without leaking its cause', async () => {
    const f = fixture();
    f.ports.authorize = async () => { throw new Error(secret); };
    const response = await createModelBroker(f.ports, f.limits).handle(call());
    await expectRefusal({
      f, response, status: 403, code: 'FORBIDDEN', message: 'The model grant does not authorize this request or is no longer active',
    });
  });

  const mediaCases: Array<{ name: string; mutate: (request: Request) => void }> = [
    { name: 'a text/plain content type', mutate: request => { request.headers.set('content-type', 'text/plain'); } },
    { name: 'a missing content type', mutate: request => { request.headers.delete('content-type'); } },
    { name: 'a gzip content encoding', mutate: request => { request.headers.set('content-encoding', 'gzip'); } },
  ];

  it.each(mediaCases)('refuses $name with an unsupported media refusal', async ({ mutate }) => {
    const f = fixture();
    const input = call();
    mutate(input.request);
    const response = await createModelBroker(f.ports, f.limits).handle(input);
    await expectRefusal({
      f, response, status: 415, code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Send uncompressed application/json to the model broker',
    });
  });

  it('accepts a charset content type and padded mixed-case identity encoding', async () => {
    const f = fixture();
    const input = call();
    input.request.headers.set('content-type', 'application/json; charset=utf-8');
    input.request.headers.set('content-encoding', ' IdEnTiTy ');
    const response = await createModelBroker(f.ports, f.limits).handle(input);
    expect(response.status).toBe(200);
    await response.text();
    expect(f.sent).toHaveLength(1);
    expect(JSON.parse(f.sent[0]!.init.body)).toEqual(chatBody);
  });

  it('refuses malformed JSON before transport', async () => {
    const f = fixture();
    const input = call();
    const request = new Request(input.request, { body: `{"model":"bound-model","content":"${secret}"` });
    const response = await createModelBroker(f.ports, f.limits).handle({ ...input, request });
    await expectRefusal({
      f, response, status: 400, code: 'BAD_REQUEST', message: 'Send a bounded native streaming model request matching the authorized model',
    });
  });
});
