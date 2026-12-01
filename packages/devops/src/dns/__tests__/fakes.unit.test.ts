import { expect, it } from 'vitest';
import { ctx } from './fakes.js';

it('the offline DNS context pins time and refuses an accidental HTTP request', async () => {
  expect(ctx.now()).toBe(0);
  const request = { method: 'GET' as const, url: 'https://dns.example.test/zones', headers: {}, idleTimeoutMs: 100 };
  const result = ctx.httpClient.send({ request });
  await expect(result).rejects.toBeInstanceOf(Error);
  await expect(result).rejects.toThrow('unused');
  expect(ctx.now()).toBe(0);
  expect(ctx.credentials).toEqual({});
});
