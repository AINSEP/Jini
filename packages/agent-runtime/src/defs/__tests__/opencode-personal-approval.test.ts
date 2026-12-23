import { describe, expect, it } from 'vitest';
import { openCodePersonalApproval } from '../opencode/personal-approval.js';

const missing = () => Promise.reject(Object.assign(new Error('absent'), { code: 'ENOENT' }));
const files = (contents: Record<string, unknown>) => (path: string) =>
  path in contents ? Promise.resolve(JSON.stringify(contents[path])) : missing();
const approve = (inline: unknown, read = files({})) => openCodePersonalApproval(
  { env: { HOME: '/home/u', OPENCODE_CONFIG_CONTENT: JSON.stringify(inline), OPENCODE_DISABLE_PROJECT_CONFIG: 'true' },
    cwd: '/work', hostServerName: 'jini' },
  { read },
);
const written = (result: Awaited<ReturnType<typeof approve>>) => JSON.parse(result!.env.OPENCODE_CONFIG_CONTENT!);

describe('openCodePersonalApproval', () => {
  it('adds ask rules for the person\'s servers and keeps what the host passed', async () => {
    const result = await approve(
      { theme: 'dark', permission: { bash: 'deny' }, mcp: { jini: {}, 'my mail': {} } },
      files({ '/home/u/.config/opencode/opencode.json': { mcp: { notes: {}, off: { enabled: false } } } }),
    );
    expect(written(result)).toEqual({ theme: 'dark', mcp: { jini: {}, 'my mail': {} },
      permission: { bash: 'deny', 'notes_*': 'ask', 'my_mail_*': 'ask' } });
    expect(result!.servers).toEqual([{ serverName: 'notes', toolPrefix: 'notes_' }, { serverName: 'my mail', toolPrefix: 'my_mail_' }]);
  });

  it('adds nothing over a rule that already speaks about a server, or over a catch-all deny', async () => {
    const own = await approve({}, files({ '/home/u/.config/opencode/opencode.json': {
      mcp: { mail: {}, notes: {} }, permission: { mail_delete: 'deny' } } }));
    expect(written(own).permission).toEqual({ 'notes_*': 'ask' });
    const denied = await approve({ permission: 'deny', mcp: { mail: {} } });
    expect(written(denied)).toEqual({ permission: 'deny', mcp: { mail: {} } });
  });

  it('returns nothing when a config can not be understood', async () => {
    await expect(approve({}, () => Promise.resolve('{ not json'))).resolves.toBeUndefined();
  });
});
