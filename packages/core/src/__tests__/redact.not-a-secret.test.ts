/** @fileoverview Text beside a secret's name that is plainly not the secret, and close calls that are. */
import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../redact.js';

const mask = (input: string): string => redactSecrets({ input });

describe('redactSecrets, values that are not secrets', () => {
  it.each([
    'password: true', 'password=false;', 'the body held "password":null}', 'secret = undefined',
    'if (user.password === undefined) return;', 'const token = getToken(x)', 'let password = await vault.read(path, id);',
    'agent_plugin_set_access_token: the \'supabase\' connection no longer points there.',
    'rotate_api_key: could not reach the server',
  ])('keeps %j', (input) => {
    expect(mask(input)).toBe(input);
  });

  it.each([
    ['password: trueblue42', 'trueblue42'],
    ['password="true"', 'true"'],
    ['password = hunter(two)', 'hunter'],
    ['const password = "hunter2xyz"', 'hunter2xyz'],
    ['const token = abc123(x)', 'abc123'],
    ['db_password: theOrchid9', 'theOrchid9'],
    ['access_token: thunderbolt is the value', 'thunderbolt'],
  ])('still masks %j', (input, secret) => {
    expect(mask(input)).not.toContain(secret);
  });
});
