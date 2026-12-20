import { expect, test } from 'vitest';
import { classifyCliAuth } from '../index.js';

test.each([
  ['{"loggedIn":false}', 'signed-out'],
  ['{"loggedIn":false,"authMethod":"none"}', 'signed-out'],
  ['{"loggedIn":true,"authMethod":"claude.ai"}', 'subscription'],
  ['{"loggedIn":true,"authMethod":"api_key"}', 'api-key'],
  ['{"loggedIn":true,"authMethod":"apiKey"}', 'api-key'],
  ['{"loggedIn":false,"authMethod":"apiKey"}', 'unknown'],
  ['{"loggedIn":true}', 'unknown'],
  ['{"loggedIn":true,"authMethod":"other"}', 'unknown'],
  ['{"loggedIn":"true","authMethod":"claude.ai"}', 'unknown'],
  ['{"authMethod":"api_key"}', 'unknown'],
  ['null', 'unknown'],
  ['bad json', 'unknown'],
  ['', 'unknown'],
])('Claude only uses stdout JSON %s', (stdout, expected) => {
  expect(classifyCliAuth({ agentId: 'claude', stdout, stderr: '{"loggedIn":true,"authMethod":"claude.ai"}' })).toBe(expected);
});

test.each([
  ['warning\n  Logged in using ChatGPT \r\n', '', 'subscription'],
  ['warning', 'LOGGED IN USING AN API KEY', 'api-key'],
  ['Logged in using API key', 'Logged in using an API key', 'api-key'],
  ['', 'Not logged in', 'signed-out'],
  ['Not logged in', 'Logged in using ChatGPT', 'unknown'],
  ['Logged in using API key\nLogged in using ChatGPT', '', 'unknown'],
  ['warning: Not logged in', 'Logged in using API key suffix', 'unknown'],
  ['Logged in using', 'ChatGPT', 'unknown'],
])('Codex uses unambiguous whole lines from %s and %s', (stdout, stderr, expected) => {
  expect(classifyCliAuth({ agentId: 'codex', stdout, stderr })).toBe(expected);
});

test('bounds combined UTF-8 evidence and never infers auth for another CLI', () => {
  const stdout = 'Not logged in';
  const stderr = 'é'.repeat(31_993) + '!';
  expect(classifyCliAuth({ agentId: 'codex', stdout, stderr })).toBe('signed-out');
  expect(classifyCliAuth({ agentId: 'codex', stdout, stderr: stderr + '!' })).toBe('unknown');
  expect(classifyCliAuth({ agentId: 'claude', stdout: '{"loggedIn":false}', stderr })).toBe('unknown');
  expect(classifyCliAuth({ agentId: 'other', stdout, stderr: '' })).toBe('unknown');
});

test.each([
  ['\x1b[1m┌ Credentials\x1b[0m\n● Work Account\n└ 1 credentials', 'subscription'],
  ['Credentials\n   Work Account', 'subscription'],
  ['Credentials\n   Other\nEnvironment\n   Work Account', 'signed-out'],
  ['┌ Credentials\n└ 0 credentials\n● Work Account', 'signed-out'],
  ['┌ Credentials\n┌ Providers\n● Work Account', 'signed-out'],
  ['Credentials\nProviders\n   Work Account', 'signed-out'],
  ['Environment\n   Work Account', 'unknown'],
  ['', 'unknown'],
])('classifies only stored login evidence (%j)', (stdout, expected) => {
  expect(classifyCliAuth({ agentId: 'custom', stdout, stderr: 'Credentials\n   Work Account' }, {
    storedCredentialMatches: line => /work account/i.test(line),
  })).toBe(expected);
});


test('subscription-only JSON status distinguishes malformed output and an account using a key', () => {
  const classify = (stdout: string) => classifyCliAuth({ agentId: 'claude', stdout, stderr: '' }, { subscriptionOnly: true });
  expect(classify('{"loggedIn":true,"authMethod":"claude.ai"}')).toBe('subscription');
  expect(classify('{"loggedIn":false,"authMethod":"api_key"}')).toBe('signed-out');
  expect(classify('{"loggedIn":true,"authMethod":"api_key"}')).toBe('signed-out');
  expect(classify('{"loggedIn":true,"authMethod":12}')).toBe('unknown');
});

test('subscription-only text status accepts CLI notices around the login phrase', () => {
  const classify = (stderr: string) => classifyCliAuth({ agentId: 'codex', stdout: '', stderr }, { subscriptionOnly: true });
  expect(classify('Status: Logged in using ChatGPT.')).toBe('subscription');
  expect(classify('Status: Logged in using an API key.')).toBe('signed-out');
  expect(classify('Status could not be checked.')).toBe('unknown');
});

test('subscription probes join stream evidence but cap each stream in UTF-8 bytes', () => {
  const stdout = 'x'.repeat(64_000);
  const status = 'Logged in using ChatGPT';
  const stderr = 'é'.repeat(31_988) + '\n' + status;
  expect(classifyCliAuth({ agentId: 'codex', stdout, stderr }, { probeMode: 'subscription' })).toBe('subscription');
  expect(classifyCliAuth({ agentId: 'codex', stdout, stderr: stderr + '!' }, { probeMode: 'subscription' })).toBe('unknown');
  expect(classifyCliAuth({ agentId: 'custom', stdout: 'Credentials', stderr: '  Work Account' }, {
    probeMode: 'subscription', storedCredentialMatches: line => line.includes('Work Account'),
  })).toBe('subscription');
});
