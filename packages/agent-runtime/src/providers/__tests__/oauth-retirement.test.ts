import { randomBytes } from 'node:crypto';
import { createPkcePair, deriveCodeChallenge } from '@jini-ai/oauth';
import { expect, test } from 'vitest';
import { redactAntigravityAuthUrls } from '../../defs/antigravity/index.js';

test('provider adapters retain verifier length and enforce RFC verifier validation', () => {
  expect(createPkcePair({ randomBytesFn: ({ byteLength }) => randomBytes(byteLength) }, { verifierBytes: 64 }).codeVerifier).toHaveLength(86);
  // arch-03 delegates validation to OAuth; short verifiers must no longer be hashed.
  expect(() => deriveCodeChallenge({ codeVerifier: 'abc' }))
    .toThrow('PKCE code verifier must be 43–128 characters (RFC 7636 §4.1)');
  expect(deriveCodeChallenge({ codeVerifier: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk' }))
    .toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});
test('Antigravity retains host and credential URL redaction byte for byte', () => {
  expect(redactAntigravityAuthUrls({ fullText: 'Visit https://accounts.google.com/new-path?foo=1\nhttps://id.example.com/a?code_verifier=x\nhttps://docs.example.com/oauth' }))
    .toBe('Visit [redacted sign-in URL]\n[redacted sign-in URL]\nhttps://docs.example.com/oauth');
});
