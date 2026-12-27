import { describe, expect, it } from 'vitest';
import { createStreamingRedactor, redactSecrets } from '../redaction.js';

describe('labels and boundaries', () => {
  it.each([
    'https://example.test/a?userCode=made-up-code', 'https://example.test/a?activationCode=made-up-code',
    'passphrase: made-up-phrase', '{"client_key":"made-up-key"}',
    'name_sk-ant-made-up-0123456789abcdef0123',
  ])('masks %s', (input) => {
    expect(redactSecrets({ input })).not.toContain('made-up');
  });

  it('masks a key joined by an underscore however it is split', () => {
    const input = 'MYKEY_ghp_madeupmadeupmadeupmadeupmadeup012345 done';
    for (let at = 1; at < input.length; at += 1) {
      const stream = createStreamingRedactor();
      const out = stream.push(input.slice(0, at)) + stream.push(input.slice(at)) + stream.flush();
      expect(out, `split at ${at}`).not.toContain('madeup');
    }
  });
});
