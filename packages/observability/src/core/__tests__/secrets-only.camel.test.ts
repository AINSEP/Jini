import { expect, it } from 'vitest';
import { redactSecretShapes } from '../secrets-only.js';

const mask = (text: string) => redactSecretShapes({ text, policy: {} }).text;

it.each([
  'dbPassword=hunter2', 'DBPassword="two made up words"', 'clientSecret: \'made-up\'', '{"refreshToken":"made-up-value"}',
  'authToken = madeupvalue123456', 'smtpPassword: madeupvalue123456',
])('masks a secret under a camel-case name: %s', text => {
  expect(mask(text)).toContain('[REDACTED:labeled_secret]');
  expect(mask(text)).not.toMatch(/hunter2|made.?up/);
  expect(mask(mask(text))).toBe(mask(text));
});

it.each([
  'nextPageToken=abc123', 'stopToken: "<end>"', 'requireToken=false', 'currentPwd: /srv/example/app',
  'accessToken = response.accessToken', 'apiToken = await getToken()', 'dbPassword: string', 'maxPassword=12',
])('leaves ordinary data and code readable: %s', text => {
  expect(mask(text)).toBe(text);
});
