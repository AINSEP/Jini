import { describe, expect, it } from 'vitest';
import { redactSecrets, redactSecretsWithCounts } from '../redact.js';

const secret = ['fixture', 'credential', '73'].join('-');

describe('JB03 credential disclosure and false positives', () => {
  it.each([
    'TokenBearer authentication remains supported',
    'X-Request-Id: request-identifier-73',
    'https://example.test/?zipcode=90210&error_code=not_found&page=2',
    '/Users/alex/Client Work/CustomerPortal2026ProductionSourceFilesAndDocuments',
    String.raw`C:\Users\Alex\Client Work\CustomerPortal2026ProductionSourceFilesAndDocuments`,
  ])('preserves non-credential text: %s', input => {
    expect(redactSecretsWithCounts({ input }, { redactPii: false })).toEqual({ redacted: input, counts: {} });
  });

  it.each(['passwd', 'pwd', 'id_token', 'auth_token', 'signing_secret', 'webhook_secret'])(
    'masks a short structured %s value without changing its neighbor', label => {
      const input = JSON.stringify({ [label]: 'tiny', page: 2 });
      const redacted = JSON.stringify({ [label]: '[REDACTED:labeled_secret]', page: 2 });
      expect(redactSecrets({ input }, { redactPii: false })).toBe(redacted);
      expect(redactSecretsWithCounts({ input: redacted }, { redactPii: false })).toEqual({ redacted, counts: {} });
    },
  );
});

describe('JB03 header credential disclosure', () => {
  it.each(['X-Custom-Auth', 'X-Service-Token', 'X-Service-Key'])(
    'masks the complete %s header value', header => {
      const input = `${header}: ${secret}\r\nAccept: text/plain`;
      const redacted = `${header}: [REDACTED:labeled_secret]\r\nAccept: text/plain`;
      const actual = redactSecrets({ input }, { redactPii: false });
      expect(actual).toBe(redacted);
      expect(actual).not.toContain(secret);
      expect(redactSecrets({ input: redacted }, { redactPii: false })).toBe(redacted);
    },
  );

  it.each(['Token', 'ApiKey'])('masks non-Bearer %s authorization', scheme => {
    const input = `Authorization: ${scheme} ${secret}\nAccept: text/plain`;
    expect(redactSecrets({ input }, { redactPii: false }))
      .toBe('Authorization: [REDACTED:labeled_secret]\nAccept: text/plain');
  });

  it.each(['Basic', 'Token', 'ApiKey'])('masks a complete custom-header %s expression', scheme => {
    expect(redactSecrets({ input: `X-Custom-Auth: ${scheme} ${secret}` }, { redactPii: false }))
      .toBe('X-Custom-Auth: [REDACTED:labeled_secret]');
  });

  it('keeps the Bearer scheme readable in a custom header', () => {
    expect(redactSecrets({ input: `X-Custom-Auth: Bearer ${secret}` }, { redactPii: false }))
      .toBe('X-Custom-Auth: Bearer [REDACTED:bearer_token]');
  });

  it('masks every quoted Digest parameter and preserves the next header', () => {
    const input = `Authorization: Digest username="${secret}", nonce="private nonce", response="response-value"\r\nAccept: text/plain`;
    const redacted = 'Authorization: [REDACTED:labeled_secret]\r\nAccept: text/plain';
    expect(redactSecrets({ input }, { redactPii: false })).toBe(redacted);
    expect(redactSecrets({ input: redacted }, { redactPii: false })).toBe(redacted);
  });
});

describe('JB03 URL credentials', () => {
  it('masks userinfo through the last at-sign without removing the host', () => {
    expect(redactSecrets({ input: 'postgres://user:p@ss4@db.example.test:5432/data' }, { redactPii: false }))
      .toBe('postgres://[REDACTED:url_credentials]@db.example.test:5432/data');
  });

  it.each(['code', 'activation_code', 'authorization_code', 'device_code', 'user_code'])(
    'still masks the credential query parameter %s', name => {
      expect(redactSecrets({ input: `https://example.test/?${name}=${secret}&page=2` }, { redactPii: false }))
        .toBe(`https://example.test/?${name}=[REDACTED:url_secret_param]&page=2`);
    },
  );
});
