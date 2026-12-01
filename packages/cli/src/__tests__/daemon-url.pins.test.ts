import { describe, expect, it } from 'vitest';
import {
  daemonUrlPolicyWarning,
  resolveDaemonUrl,
  sanitizeDaemonUrlForDisplay,
  type ResolveDaemonUrlOptions,
} from '../daemon-url.js';

// Characterization pins for daemon-url.ts (SEC: decides which daemon the CLI talks to).
// Written against the pre-refactor code and kept as the behaviour contract afterwards.

type Discover = NonNullable<ResolveDaemonUrlOptions['discover']>;

function recordingDiscover({ result }: { result: string | null }): { discover: Discover; calls: NodeJS.ProcessEnv[] } {
  const calls: NodeJS.ProcessEnv[] = [];
  const discover: Discover = async ({ env }) => {
    calls.push(env);
    return result;
  };
  return { discover, calls };
}

const ENV = 'JINI_PIN_DAEMON_URL';

function buildOptions(steps: {
  flagUrl: string | undefined;
  discover: Discover | undefined;
}): ResolveDaemonUrlOptions {
  return {
    envVarName: ENV,
    ...(steps.flagUrl !== undefined ? { flagUrl: steps.flagUrl } : {}),
    ...(steps.discover !== undefined ? { discover: steps.discover } : {}),
  };
}

// Each live step can be absent, empty or populated; verify all 27 combinations.
describe('resolveDaemonUrl resolution-order truth table', () => {
  const states = ['absent', 'empty', 'set'] as const;
  type State = (typeof states)[number];
  const cases: Array<[State, State, State]> = [];
  for (const f of states) for (const e of states) for (const d of states) cases.push([f, e, d]);
  const value = (state: State, url: string): string | undefined => ({ absent: undefined, empty: '', set: url })[state];

  it.each(cases)('flag=%s env=%s discover=%s', async (f, e, d) => {
    const { discover, calls } = recordingDiscover({ result: value(d, 'http://127.0.0.1:3') ?? null });
    const flagUrl = value(f, 'http://127.0.0.1:1');
    const envUrl = value(e, 'http://127.0.0.1:2');
    const env = envUrl === undefined ? {} : { [ENV]: envUrl };
    const options = buildOptions({ flagUrl, discover: d === 'absent' ? undefined : discover });
    const expected = [flagUrl, envUrl, value(d, 'http://127.0.0.1:3')].find((v) => v !== undefined && v.length > 0);
    const result = resolveDaemonUrl({ env }, options);
    await (expected === undefined
      ? expect(result).rejects.toThrow('no daemon URL resolved: pass flagUrl, set envVarName on a populated env var, or supply a discover() probe.')
      : expect(result).resolves.toBe(expected));
    expect(calls).toEqual(d !== 'absent' && f !== 'set' && e !== 'set' ? [env] : []);
  });
});

describe('resolveDaemonUrl edge pins', () => {
  it('treats a null flagUrl as unset', async () => {
    await expect(resolveDaemonUrl({ env: {} }, { flagUrl: null, discover: async () => 'http://127.0.0.1:9' })).resolves.toBe('http://127.0.0.1:9');
  });

  it('ignores a populated env var when envVarName is not given', async () => {
    await expect(
      resolveDaemonUrl({ env: { [ENV]: 'http://127.0.0.1:2' } }, { discover: async () => 'http://127.0.0.1:9' }),
    ).resolves.toBe('http://127.0.0.1:9');
  });

  it('looks up the empty-string env key when envVarName is the empty string', async () => {
    await expect(resolveDaemonUrl({ env: { '': 'http://127.0.0.1:5' } }, { envVarName: '' })).resolves.toBe('http://127.0.0.1:5');
  });

  it('hands discover() the resolved env by identity', async () => {
    const seen: NodeJS.ProcessEnv[] = [];
    const env = { OTHER: 'x' };
    const discover: Discover = async ({ env: e }) => {
      seen.push(e);
      return 'http://127.0.0.1:3';
    };
    await resolveDaemonUrl({ env }, { discover });
    expect(seen).toEqual([env]);
    expect(seen[0]).toBe(env);
  });

  it('propagates a discover() rejection unchanged', async () => {
    const discover: Discover = async () => {
      throw new Error('probe exploded');
    };
    await expect(resolveDaemonUrl({ env: {} }, { discover })).rejects.toThrow('probe exploded');
  });

  it('throws a TypeError when an untyped discover() resolves undefined (type-violating input)', async () => {
    // Malformed-input fixture: a JS caller breaking the `string | null` contract.
    const discover = (async () => undefined) as unknown as Discover;
    await expect(resolveDaemonUrl({ env: {} }, { discover })).rejects.toThrow(TypeError);
  });

  it('warns exactly once, with the sanitized URL, for whichever step won', async () => {
    const messages: string[] = [];
    const { discover } = recordingDiscover({ result: 'http://user:pw@remote.example:4111' });
    await resolveDaemonUrl({ env: {} }, { discover, warn: ({ message }) => { messages.push(message); } });
    expect(messages).toEqual([
      'daemon URL http://remote.example:4111/ is neither loopback nor HTTPS; traffic to a remote, non-HTTPS daemon is not encrypted.',
    ]);
  });

  it('returns the URL verbatim (credentials included) while only the warning is sanitized', async () => {
    const messages: string[] = [];
    const url = await resolveDaemonUrl({ env: {} }, { flagUrl: 'http://user:pw@remote.example', warn: ({ message }) => { messages.push(message); } });
    expect(url).toBe('http://user:pw@remote.example');
    expect(messages[0]).not.toContain('pw');
  });
});

describe('daemonUrlPolicyWarning truth table', () => {
  it.each([
    ['https://remote.example', null],
    ['HTTPS://remote.example', null],
    ['http://localhost:1', null],
    ['http://LOCALHOST:1', null],
    ['http://[::1]:1', null],
    ['http://127.255.0.1', null],
    ['ws://127.0.0.1', null],
    ['http://localhost.evil.example', 'warn'],
    ['http://128.0.0.1', 'warn'],
    ['http://0.0.0.0', 'warn'],
    ['ws://remote.example', 'warn'],
    ['wss://remote.example', 'warn'],
    ['file:///etc/passwd', 'warn'],
    ['http://', null],
    ['', null],
  ] as const)('%s -> %s', (url, expected) => {
    const warning = daemonUrlPolicyWarning({ url });
    if (expected === null) expect(warning).toBeNull();
    else expect(warning).toMatch(/^daemon URL .* is neither loopback nor HTTPS; traffic to a remote, non-HTTPS daemon is not encrypted\.$/);
  });

  it('is silent for an unparseable URL, so a garbage remote value is never warned about (reported, not fixed)', () => {
    expect(daemonUrlPolicyWarning({ url: 'http://remote example:4111' })).toBeNull();
  });
});

describe('sanitizeDaemonUrlForDisplay pins', () => {
  it('strips a username-only userinfo', () => {
    expect(sanitizeDaemonUrlForDisplay({ url: 'http://user@remote.example/x' })).toBe('http://remote.example/x');
  });

  it('strips a password-only userinfo', () => {
    expect(sanitizeDaemonUrlForDisplay({ url: 'http://:pw@remote.example/x' })).toBe('http://remote.example/x');
  });

  it('leaves an unparseable value without a scheme unchanged', () => {
    expect(sanitizeDaemonUrlForDisplay({ url: 'user:pw@bad host' })).toBe('user:pw@bad host');
  });

  it('leaks a malformed URL password that contains "/" because the fallback regex stops at "/" (reported, not fixed)', () => {
    expect(sanitizeDaemonUrlForDisplay({ url: 'http://u:pa/ss@bad host' })).toBe('http://u:pa/ss@bad host');
  });

  it('leaks the tail of a malformed URL password that contains "@" because only the first "@" segment is stripped (reported, not fixed)', () => {
    expect(sanitizeDaemonUrlForDisplay({ url: 'http://u:x@y@bad host' })).toBe('http://y@bad host');
  });
});
