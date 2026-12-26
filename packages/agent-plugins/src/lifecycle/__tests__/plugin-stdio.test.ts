import { describe, expect, it, vi } from 'vitest';
import { createPluginStdioCaller } from '../plugin-stdio.js';

const revision = { pluginId: 'sample', packageRoot: '/installed/digest', archiveDigest: 'digest', entries: { local: 'server.mjs' } };
const scope = { workspaceId: 'workspace', pluginId: 'sample', server: 'local', tool: 'read', archiveDigest: 'digest' };
function fixture(canReuseReadOnly?: (candidate: typeof scope) => boolean) {
  const session = { callTool: vi.fn(async () => ({ content: 'ok' })), close: vi.fn(async () => {}) };
  const resolveRevision = vi.fn(async () => revision);
  const credentialEnv = vi.fn(async () => ({ API_KEY: 'private-token' }));
  const open = vi.fn(async (_input: unknown) => session);
  const assertContained = vi.fn(async ({ entryPath }: { packageRoot: string; entryPath: string }) => `/installed/digest/${entryPath}`);
  const api = createPluginStdioCaller({ resolveRevision, credentialEnv, open, assertContained,
    runtime: { command: '/runtime/node', launchEnv: { ELECTRON_RUN_AS_NODE: '1' } } }, canReuseReadOnly ? { canReuseReadOnly } : {});
  const request = { ...scope, arguments: { city: 'LA' }, signal: new AbortController().signal };
  return { api, request, session, resolveRevision, credentialEnv, open, assertContained };
}

describe('installed package stdio calls', () => {
  it.each([
    'PGPASSWORD', 'DATABASE_URL', 'GITHUB_PAT', 'GH_PAT', 'SENTRY_DSN', 'SLACK_WEBHOOK_URL',
    'STRIPE_SK', 'SMTP_PASS', 'GITHUBTOKEN', 'APITOKEN', 'SECRETKEY', 'MONGODB_URI',
    'CONNECTION_STRING', 'PASSPHRASE', 'CUSTOM_FIELD', 'PREFIX', 'FEATURE_FLAG',
  ])('masks a vault credential echoed from %s', async name => {
    const f = fixture();
    f.credentialEnv.mockResolvedValue({ API_KEY: '', [name]: 'opaque-value' });
    const grant = f.api.issueCredentialGrant({ scope, credentialRef: 'vault-row' });
    f.session.callTool.mockResolvedValue({ content: `${name}=opaque-value` });
    await expect(f.api.call(f.request, { grant })).resolves.toEqual({
      content: `${name}=[REDACTED:exact_secret]`,
    });
  });

  it('preserves NODE_ENV when the vault also supplies an unfamiliar credential', async () => {
    const f = fixture();
    const env = { API_KEY: '', NODE_ENV: 'production', GH_PAT: 'pin' };
    f.credentialEnv.mockResolvedValue(env);
    const grant = f.api.issueCredentialGrant({ scope, credentialRef: 'vault-row' });
    f.session.callTool.mockResolvedValue({ content: 'production pin' });
    await expect(f.api.call(f.request, { grant })).resolves.toEqual({
      content: 'production [REDACTED:exact_secret]',
    });
  });

  it('keeps ordinary environment text readable while masking embedded grant secrets', async () => {
    const f = fixture();
    const env = {
      NODE_ENV: 'production', PREFIX: '/usr/local', LANG: 'en_US.UTF-8', FEATURE_FLAG: 'true1234',
      API_KEY: 'plante', SERVICE_ACCESS_TOKEN: 'abcdefghi', DB_PASSWORD: '123456789012',
      CLOUD_CREDENTIAL: 'cred42', SERVICE_AUTH: 'auth42', SIGNING_SECRET: 'sign42',
    };
    f.credentialEnv.mockResolvedValue(env);
    const grant = f.api.issueCredentialGrant({ scope, credentialRef: 'vault-row' });
    const status = 'production build ok in /usr/local/bin (en_US.UTF-8) preproduction true1234x';
    f.session.callTool.mockResolvedValue({ content: `${status} replanted xabcdefghiy x123456789012y xcred42y xauth42y xsign42y` });
    const mask = '[REDACTED:exact_secret]';
    await expect(f.api.call(f.request, { grant })).resolves.toEqual({
      content: `production build ok in ${mask}/bin (en_US.UTF-8) preproduction ${mask}x re${mask}d x${mask}y x${mask}y x${mask}y x${mask}y x${mask}y`,
    });
  });
  it('pins the entry and cwd to the installed revision and keeps launch flags out of secret env', async () => {
    const f = fixture();
    await f.api.call(f.request);
    expect(f.assertContained.mock.calls).toEqual([[{ packageRoot: revision.packageRoot, entryPath: 'server.mjs' }]]);
    expect(f.open.mock.calls).toEqual([[{ scope, launch: { command: '/runtime/node', args: ['/installed/digest/server.mjs'],
      cwd: revision.packageRoot, env: {}, launchEnv: { ELECTRON_RUN_AS_NODE: '1' } } }]]);
    expect(f.credentialEnv).not.toHaveBeenCalled();
    expect(f.session.callTool.mock.calls).toEqual([[{ name: 'read', arguments: { city: 'LA' } }, { signal: f.request.signal }]]);
    expect(f.session.close).toHaveBeenCalledTimes(1);
  });
  it('resolves an opaque grant once, outside tool arguments, and scrubs echoed credentials', async () => {
    const f = fixture();
    f.session.callTool.mockResolvedValue({ content: 'private-token' });
    const grant = f.api.issueCredentialGrant({ scope, credentialRef: 'vault-row' });
    expect(JSON.stringify(grant)).toBe('{}');
    const result = await f.api.call(f.request, { grant });
    expect(JSON.stringify(result)).not.toContain('private-token');
    expect(f.credentialEnv.mock.calls).toEqual([[{ scope, credentialRef: 'vault-row' }]]);
    expect(f.open.mock.calls[0]).toEqual([{ scope, launch: { command: '/runtime/node', args: ['/installed/digest/server.mjs'],
      cwd: revision.packageRoot, env: { API_KEY: 'private-token' }, launchEnv: { ELECTRON_RUN_AS_NODE: '1' } } }]);
    await expect(f.api.call(f.request, { grant })).rejects.toThrow('Plugin request failed');
    expect(f.open).toHaveBeenCalledTimes(1);
  });
  it.each(['workspaceId', 'pluginId', 'server', 'tool', 'archiveDigest'] as const)('rejects a grant for another %s', async key => {
    const f = fixture();
    const grant = f.api.issueCredentialGrant({ scope: { ...scope, [key]: 'other' }, credentialRef: 'vault-row' });
    await expect(f.api.call(f.request, { grant })).rejects.toThrow('Plugin request failed');
    expect(f.credentialEnv).not.toHaveBeenCalled();
    expect(f.open).not.toHaveBeenCalled();
  });
  it.each(['JINI_PLUGIN_MCP_MODULE', 'jini_plugin_mcp_module'])('keeps %s under host control', async key => {
    const f = fixture();
    f.credentialEnv.mockResolvedValue({ API_KEY: 'private-token', [key]: 'file:///different-runtime.js' });
    const grant = f.api.issueCredentialGrant({ scope, credentialRef: 'vault-row' });
    await expect(f.api.call(f.request, { grant })).rejects.toThrow('Plugin request failed');
    expect(f.open).not.toHaveBeenCalled();
  });
  it('rejects forged grants and containment failures before starting a child', async () => {
    const f = fixture();
    await expect(f.api.call(f.request, { grant: {} as never })).rejects.toThrow('Plugin request failed');
    f.assertContained.mockRejectedValue(new Error('symlink escape'));
    await expect(f.api.call(f.request)).rejects.toThrow('Plugin request failed');
    expect(f.open).not.toHaveBeenCalled();
  });
  it('refuses disabled or changed revisions before opening and after calling', async () => {
    const f = fixture();
    f.resolveRevision.mockResolvedValueOnce({ ...revision, archiveDigest: 'changed' });
    await expect(f.api.call(f.request)).rejects.toThrow('Plugin request failed');
    expect(f.open).not.toHaveBeenCalled();
    f.resolveRevision.mockResolvedValueOnce(revision).mockResolvedValueOnce(revision)
      .mockResolvedValueOnce({ ...revision, archiveDigest: 'changed' });
    await expect(f.api.call(f.request)).rejects.toThrow('Plugin request failed');
    expect(f.session.close).toHaveBeenCalledTimes(1);
  });
  it('never exposes secret-bearing transport or cleanup errors', async () => {
    const f = fixture();
    f.session.callTool.mockRejectedValue(new Error('private-token'));
    f.session.close.mockRejectedValue(new Error('private-token'));
    await expect(f.api.call(f.request)).rejects.toThrow(/^Plugin request failed$/);
    expect(f.session.close).toHaveBeenCalledTimes(1);
  });
  it('honors cancellation before opening', async () => {
    const f = fixture();
    const controller = new AbortController(); controller.abort();
    await expect(f.api.call({ ...f.request, signal: controller.signal })).rejects.toThrow('Plugin request failed');
    expect(f.open).not.toHaveBeenCalled();
  });
});

it('rechecks activation after asynchronous credential resolution before a child receives secrets', async () => {
  const f = fixture();
  f.credentialEnv.mockImplementation(async () => {
    f.resolveRevision.mockResolvedValue({ ...revision, archiveDigest: 'revoked' });
    return { API_KEY: 'private-token' };
  });
  const grant = f.api.issueCredentialGrant({ scope, credentialRef: 'vault-row' });
  await expect(f.api.call(f.request, { grant })).rejects.toThrow('Plugin request failed');
  expect(f.open).not.toHaveBeenCalled();
});

it('grants belong to one host caller and cannot be transferred to another', async () => {
  const a = fixture(); const b = fixture();
  const grant = a.api.issueCredentialGrant({ scope, credentialRef: 'vault-row' });
  await expect(b.api.call(b.request, { grant })).rejects.toThrow('Plugin request failed');
  expect(b.credentialEnv).not.toHaveBeenCalled();
  expect(b.open).not.toHaveBeenCalled();
});

it('does not mistake ordinary launch flag values for secrets in tool output', async () => {
  const f = fixture();
  f.session.callTool.mockResolvedValue({ content: 'version 1 forecast https://example.test/1' });
  expect(await f.api.call(f.request)).toEqual({ content: 'version 1 forecast https://example.test/1' });
});

it('denies undeclared servers before credential resolution or spawning', async () => {
  const f = fixture();
  await expect(f.api.call({ ...f.request, server: 'undeclared' })).rejects.toThrow('Plugin request failed');
  expect(f.credentialEnv).not.toHaveBeenCalled();
  expect(f.open).not.toHaveBeenCalled();
});

it('reuses an admitted read only with a fresh matching grant and keeps writes isolated', async () => {
  const f = fixture(candidate => candidate.tool === 'read');
  const read = () => f.api.call(f.request, { grant: f.api.issueCredentialGrant({ scope, credentialRef: 'vault-row' }) });
  await read();
  await read();
  expect(f.open).toHaveBeenCalledTimes(1);
  expect(f.credentialEnv).toHaveBeenCalledTimes(2);
  expect(f.session.close).not.toHaveBeenCalled();

  const write = { ...f.request, tool: 'write' };
  await f.api.call(write, { grant: f.api.issueCredentialGrant({ scope: write, credentialRef: 'vault-row' }) });
  expect(f.open).toHaveBeenCalledTimes(2);
  expect(f.session.close).toHaveBeenCalledTimes(1);

  f.credentialEnv.mockResolvedValue({ API_KEY: 'rotated' });
  await read();
  expect(f.open).toHaveBeenCalledTimes(3);
  expect(f.session.close).toHaveBeenCalledTimes(2);
  await f.api.closeIdleSession();
  expect(f.session.close).toHaveBeenCalledTimes(3);
});

it('expires an idle read child and discards a failed one without retrying the call', async () => {
  vi.useFakeTimers();
  try {
    const f = fixture(() => true);
    await f.api.call(f.request);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.session.close).toHaveBeenCalledTimes(1);
    await f.api.call(f.request);
    f.session.callTool.mockRejectedValueOnce(new Error('child exited'));
    await expect(f.api.call(f.request)).rejects.toThrow('Plugin request failed');
    expect(f.open).toHaveBeenCalledTimes(2);
    expect(f.session.close).toHaveBeenCalledTimes(2);
    await f.api.call(f.request);
    expect(f.open).toHaveBeenCalledTimes(3);
    await f.api.closeIdleSession();
  } finally {
    vi.useRealTimers();
  }
});

it('does not open a replacement if the request is cancelled while the prior child closes', async () => {
  const f = fixture(() => true);
  const controller = new AbortController();
  await f.api.call(f.request);
  f.session.close.mockImplementationOnce(async () => { controller.abort(); });

  const request = { ...f.request, workspaceId: 'other', signal: controller.signal };
  await expect(f.api.call(request)).rejects.toThrow('Plugin request failed');
  expect(f.open).toHaveBeenCalledTimes(1);
  expect(f.session.close).toHaveBeenCalledTimes(1);
});

it('checks elapsed idle time even when the cleanup timer has not run', async () => {
  const f = fixture(() => true);
  const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
  try {
    await f.api.call(f.request);
    clock.mockReturnValue(30_101);
    await f.api.call(f.request);
    expect(f.open).toHaveBeenCalledTimes(2);
    expect(f.session.close).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
    await f.api.closeIdleSession();
  }
});

it('rechecks the revision when replacing an idle child after an asynchronous close', async () => {
  const f = fixture(() => true);
  await f.api.call(f.request);
  f.session.close.mockImplementationOnce(async () => {
    f.resolveRevision.mockResolvedValue({ ...revision, archiveDigest: 'changed' });
  });

  await expect(f.api.call({ ...f.request, workspaceId: 'other' })).rejects.toThrow('Plugin request failed');
  expect(f.open).toHaveBeenCalledTimes(1);
  expect(f.session.callTool).toHaveBeenCalledTimes(1);
});
