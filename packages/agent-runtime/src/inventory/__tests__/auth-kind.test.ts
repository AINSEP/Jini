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
