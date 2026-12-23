import { expect, test } from 'vitest';
import type { HttpRequest, HttpResponse } from '@jini-ai/core/primitives';
import { fetchPublicImage } from '../../public-image.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function ports(responses: Array<Partial<HttpResponse>>) {
  const requests: HttpRequest[] = [];
  return {
    requests,
    ports: {
      dns: { resolve: async ({ hostname }: { hostname: string }) => (hostname === 'inside.example' ? ['10.0.0.1'] : ['93.184.216.34']) },
      transport: {
        requestPinned: async ({ request }: { request: HttpRequest }) => {
          requests.push(request);
          return { status: 200, headers: {}, bodyText: '', ...responses[requests.length - 1] } as HttpResponse;
        },
      },
    },
  };
}

test('returns the bytes with the type read from them and a data URL', async () => {
  const { ports: fake } = ports([{ headers: { 'content-type': 'text/html' }, bodyBytes: PNG }]);
  const image = await fetchPublicImage({ url: 'https://example.com/a' }, { ports: fake });
  expect(image).toEqual({ bytes: PNG, contentType: 'image/png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' });
});

test.each([
  ['http://example.com/a', 'not-https'],
  ['https://me:secret@example.com/a', 'credentials-in-address'],
  ['example.com/a', 'invalid-address'],
  ['https://inside.example/a', 'address-refused'],
])('refuses %s before connecting', async (url, code) => {
  const fake = ports([]);
  await expect(fetchPublicImage({ url }, { ports: fake.ports })).rejects.toMatchObject({ code });
  expect(fake.requests).toHaveLength(0);
});

test.each([
  ['https://inside.example/a', 'address-refused'],
  ['http://example.com/a', 'address-refused'],
])('checks a redirect to %s again', async (location, code) => {
  const fake = ports([{ status: 302, headers: { location } }]);
  await expect(fetchPublicImage({ url: 'https://example.com/a' }, { ports: fake.ports })).rejects.toMatchObject({ code });
  expect(fake.requests).toHaveLength(1);
});

test.each([
  [{ bodyBytes: new TextEncoder().encode('<svg/>') }, 'unsupported-type'],
  [{ status: 404 }, 'http-status'],
  [{ bodyBytes: new Uint8Array([...PNG, 0, 0]) }, 'too-large'],
])('refuses a response: %o', async (response, code) => {
  await expect(fetchPublicImage({ url: 'https://example.com/a' }, { maxBytes: 8, ports: ports([response]).ports }))
    .rejects.toMatchObject({ code });
});

test('says an unreachable server plainly and keeps the network error as the cause', async () => {
  const cause = new Error('connect ECONNREFUSED 93.184.216.34:443');
  const { ports: fake } = ports([]);
  const transport = { requestPinned: async (): Promise<HttpResponse> => { throw cause; } };
  await expect(fetchPublicImage({ url: 'https://example.com/a' }, { ports: { ...fake, transport } }))
    .rejects.toMatchObject({ code: 'unreachable', message: 'The image server could not be reached. Check the address and try again.', cause });
});
