import { describe, expect, it } from 'vitest';
import { createOAuthPublicAddressPolicy, createOAuthUrlGuard } from '../src/index.js';

const assertAllowed = () => undefined;
const check = (guard: ReturnType<typeof createOAuthUrlGuard>, raw: string) => () => guard.assertSafeUrl({ raw, label: 'token' });

describe('private target refusal', () => {
  it('refuses local and non-public URL hosts only when asked', () => {
    const strict = createOAuthUrlGuard({ assertAllowed }, { publicTargetsOnly: true, allowedPrivateHosts: ['10.0.0.5'] });
    for (const host of ['localhost', 'localhost.', 'nas.local', '127.0.0.1', '10.0.0.1', '169.254.169.254', '0.0.0.0', '[::1]', '[::ffff:192.168.1.1]']) {
      expect(check(strict, `https://${host}/token`), host).toThrow(/private, loopback/);
    }
    expect(check(strict, 'https://id.example.com/token')).not.toThrow();
    expect(check(strict, 'https://10.0.0.5/token')).not.toThrow();
    expect(check(createOAuthUrlGuard({ assertAllowed }), 'https://10.0.0.1/token')).not.toThrow();
    const local = createOAuthUrlGuard({ assertAllowed }, { publicTargetsOnly: true, allowLoopbackHttp: true });
    expect(check(local, 'http://127.0.0.1:3000/token')).not.toThrow();
  });

  it('refuses a name that resolves to a non-public address', () => {
    const policy = createOAuthPublicAddressPolicy({}, { allowedPrivateHosts: ['auth.lan'], allowLoopback: true });
    const resolve = (hostname: string, address: string) => () => policy.assertAllowed({ hostname, address, family: 4 });
    for (const address of ['10.0.0.1', '127.0.0.1', '169.254.169.254', 'not-an-address']) {
      expect(resolve('id.example.com', address), address).toThrow(expect.objectContaining({ code: 'OAUTH_UNSAFE_ENDPOINT' }));
    }
    expect(resolve('id.example.com', '93.184.216.34')).not.toThrow();
    expect(resolve('auth.lan', '192.168.1.2')).not.toThrow();
    expect(resolve('localhost', '127.0.0.1')).not.toThrow();
  });
});
