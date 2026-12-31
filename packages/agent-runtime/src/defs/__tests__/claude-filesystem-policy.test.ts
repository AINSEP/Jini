import { existsSync, mkdtempSync, mkdirSync, promises as fsPromises, realpathSync, writeFileSync, rmSync, symlinkSync, unlinkSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeContext } from '@jini-ai/core/contracts/agents';
import { assertClaudeFilesystemSupport, claudeFilesystemRuntimePaths, LOCAL_FULL_SECRET_PATHS, createClaudeFilesystemSupportProbe, claudeFilesystemSettings, validateFilesystemLaunch, validateReadOnlyExtraDirs } from '../../claude-filesystem-policy.js';
import { claudeAgentDef } from '../claude/index.js';

// Owner decision 2026-10-23 / FS-REVIEW phase 1. Real filesystem canaries, no mocked containment.
const fixtures: string[] = [];
afterEach(() => { for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true }); });

function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'filesystem-policy-'));
  fixtures.push(base);
  const site = join(base, 'site');
  const outside = join(base, 'site-other');
  mkdirSync(site); mkdirSync(outside);
  writeFileSync(join(site, 'inside.txt'), 'inside');
  writeFileSync(join(outside, 'outside-canary.txt'), 'OUTSIDE_CANARY_CONTENT');
  return { base, site, outside };
}

const canonical = (path: string) => process.platform === 'win32' ? realpathSync.native(path) : realpathSync(path);

describe('host filesystem launch boundary', () => {
  it('permits the canonical site and in-site attachment directories', () => {
    const { site } = fixture();
    mkdirSync(join(site, 'uploads'));
    expect(validateFilesystemLaunch({ filesystemRoot: site, cwd: site, extraAllowedDirs: [join(site, 'uploads')] }, {})).toBe(canonical(site));
  });

  it('refuses absolute outside paths, parent traversal and a sibling with the same prefix', () => {
    const { site, outside } = fixture();
    for (const path of [outside, '..', '../site-other', join(outside, 'outside-canary.txt')]) {
      const rejectedPath = relative(canonical(site), canonical(resolve(site, path)));
      expect(() => validateFilesystemLaunch({ filesystemRoot: site, cwd: site, extraAllowedDirs: [path] }, {})).toThrow(`path '${rejectedPath}' resolves outside the allowed root`);
    }
    expect(() => validateFilesystemLaunch({ filesystemRoot: site, cwd: outside }, {})).toThrow('Working directory must equal filesystemRoot');
    expect(() => validateFilesystemLaunch({ filesystemRoot: 'relative', cwd: site }, {})).toThrow('filesystemRoot must be an absolute directory');
    if (process.platform === 'win32') {
      expect(() => validateFilesystemLaunch({ filesystemRoot: join(site, 'missing'), cwd: site }, {})).toThrow(`ENOENT: no such file or directory, realpath '${join(site, 'missing')}'`);
    } else {
      expect(() => validateFilesystemLaunch({ filesystemRoot: join(site, 'missing'), cwd: site }, {})).toThrow(`ENOENT: no such file or directory, lstat '${join(realpathSync(site), 'missing')}'`);
    }
  });

  it.skipIf(process.platform === 'win32')('refuses external, broken and replaced symlinks', () => {
    const { site, outside } = fixture();
    const alias = join(site, 'alias');
    symlinkSync(site, alias);
    expect(validateFilesystemLaunch({ filesystemRoot: site, cwd: site, extraAllowedDirs: [alias] }, {})).toBe(realpathSync(site));
    unlinkSync(alias); symlinkSync(outside, alias);
    expect(() => validateFilesystemLaunch({ filesystemRoot: site, cwd: site, extraAllowedDirs: [alias] }, {})).toThrow(`path '${relative(realpathSync(site), realpathSync(outside))}' resolves outside the allowed root`);
    unlinkSync(alias); symlinkSync(join(outside, 'missing'), alias);
    expect(() => validateFilesystemLaunch({ filesystemRoot: site, cwd: site, extraAllowedDirs: [alias] }, {})).toThrow(`ENOENT: no such file or directory, stat '${join(realpathSync(site), 'alias')}'`);
  });

  it('canonicalizes a short-name site alias against an asynchronous cwd and attachment', async () => {
    const { site } = fixture();
    const staged = join(site, '.agent-runtime');
    mkdirSync(staged, { recursive: true });
    writeFileSync(join(site, 'image.png'), 'png');
    const cwd = await fsPromises.realpath(site);
    const stagedReal = await fsPromises.realpath(staged);
    const imageReal = await fsPromises.realpath(join(site, 'image.png'));
    expect(validateFilesystemLaunch({ filesystemRoot: site, cwd, extraAllowedDirs: [stagedReal], imagePaths: [imageReal] }, {})).toBe(cwd);
  });

  it('canonicalizes a flipped drive-letter root', async () => {
    const { site } = fixture();
    const rawRoot = process.platform === 'win32' && /^[A-Za-z]:/.test(site)
      ? (site.charAt(0) === site.charAt(0).toLowerCase() ? site.charAt(0).toUpperCase() + site.slice(1) : site.charAt(0).toLowerCase() + site.slice(1))
      : site;
    const cwd = await fsPromises.realpath(site);
    expect(validateFilesystemLaunch({ filesystemRoot: rawRoot, cwd }, {})).toBe(await fsPromises.realpath(site));
  });

  it('refuses attachments and images reached through an in-site junction', () => {
    const { base, site, outside } = fixture();
    const alias = join(site, 'alias');
    symlinkSync(outside, alias, process.platform === 'win32' ? 'junction' : 'dir');
    expect(() => validateFilesystemLaunch({ filesystemRoot: site, cwd: site, extraAllowedDirs: [alias] }, {})).toThrow(`path '${relative(canonical(site), canonical(outside))}' resolves outside the allowed root`);
    expect(() => validateFilesystemLaunch({ filesystemRoot: site, cwd: site, imagePaths: [join(alias, 'outside-canary.txt')] }, {})).toThrow(`path '${relative(canonical(site), canonical(join(outside, 'outside-canary.txt')))}' resolves outside the allowed root`);
    expect(() => validateReadOnlyExtraDirs({ filesystemRoot: site, dirs: [alias] }, { homeDir: base })).toThrow('Read-only directory must not be a symlink');
  });

  it('refuses outside images independently of the original directory list', () => {
    const { site, outside } = fixture();
    const imagePaths = [join(outside, 'outside-canary.txt')];
    expect(() => validateFilesystemLaunch({ filesystemRoot: site, cwd: site, extraAllowedDirs: [], imagePaths }, {})).toThrow(`path '${relative(canonical(site), canonical(join(outside, 'outside-canary.txt')))}' resolves outside the allowed root`);
  });
});

describe('Claude enforcement availability', () => {
  function executable() {
    const { base } = fixture();
    const launchPath = join(base, 'claude'); writeFileSync(launchPath, 'never executed');
    return launchPath;
  }

  it.each(['2.1.248 (Claude Code)', '2.1.284 (Claude Code)'])('reports known unsupported evidence: %s', async stdout => {
    const probe = vi.fn().mockResolvedValue({ stdout, stderr: '' });
    await expect(assertClaudeFilesystemSupport({ agentId: 'claude', launchPath: executable(), env: {} }, { probe })).resolves.toBe(false);
  });
  it.each(['2.1.285 (Claude Code)', '2.1.309 (Claude Code)', '3.0.0 (Claude Code)'])('accepts a supported official version: %s', async stdout => {
    const launchPath = executable();
    const probe = vi.fn().mockResolvedValue({ stdout, stderr: '' });
    await expect(assertClaudeFilesystemSupport({ agentId: 'claude', launchPath, env: {} }, { probe })).resolves.toBe(true);
    expect(probe).toHaveBeenCalledWith({ command: launchPath, args: ['--version'] }, { options: { env: {}, timeout: 5000 } });
  });
  it('reports unsupported providers and forks without probing or exposing outside canaries', async () => {
    const probe = vi.fn();
    for (const [agentId, launchPath] of [['codex', '/outside/CANARY/codex'], ['claude', '/outside/CANARY/openclaude']]) {
      expect(await assertClaudeFilesystemSupport({ agentId: agentId!, launchPath: launchPath!, env: {} }, { probe })).toBe(false);
    }
    expect(probe).not.toHaveBeenCalled();
  });
  it('shares concurrent probes by path/mtime and reprobes after the executable changes', async () => {
    const assertClaudeFilesystemSupport = createClaudeFilesystemSupportProbe({});
    const launchPath = executable();
    const probe = vi.fn().mockResolvedValue({ stdout: '2.1.309 (Claude Code)', stderr: '' });
    const required = { agentId: 'claude', launchPath, env: {} };
    expect(await Promise.all([assertClaudeFilesystemSupport(required, { probe }), assertClaudeFilesystemSupport(required, { probe })])).toEqual([true, true]);
    expect(probe).toHaveBeenCalledTimes(1);
    utimesSync(launchPath, new Date(1), new Date(1));
    expect(await assertClaudeFilesystemSupport(required, { probe })).toBe(true);
    expect(probe).toHaveBeenCalledTimes(2);
  });
  it.each(['timeout', 'unknown-output'])('retries %s once with a longer timeout and caches uncertainty without output', async scenario => {
    const assertClaudeFilesystemSupport = createClaudeFilesystemSupportProbe({});
    const probe = scenario === 'timeout' ? vi.fn().mockRejectedValue(new Error('OUTSIDE_CANARY_CONTENT'))
      : vi.fn().mockResolvedValue({ stdout: 'OUTSIDE_CANARY_NAME', stderr: 'OUTSIDE_CANARY_CONTENT' });
    const required = { agentId: 'claude', launchPath: executable(), env: {} };
    expect(await assertClaudeFilesystemSupport(required, { probe })).toBeUndefined();
    expect(await assertClaudeFilesystemSupport(required, { probe })).toBeUndefined();
    expect(probe.mock.calls.map(call => call[1].options.timeout)).toEqual([5000, 15000]);
  });
  it('recovers on the longer retry', async () => {
    const probe = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce({ stdout: '2.1.309 (Claude Code)', stderr: '' });
    expect(await assertClaudeFilesystemSupport({ agentId: 'claude', launchPath: executable(), env: {} }, { probe })).toBe(true);
    expect(probe).toHaveBeenCalledTimes(2);
  });
});

describe('mandatory native launch settings', () => {
  it('retains shell/file tools while parity, user settings and supplied directories cannot widen the root', () => {
    const { site } = fixture();
    const args = claudeAgentDef.buildArgs({ prompt: 'hello', imagePaths: [] }, { extraAllowedDirs: [site], options: {
      filesystemRoot: site, cliParity: true, permissionMode: 'bypass', nativeToolAccess: true,
      nativeCapabilities: { shell: true, fileWrite: true, userSettings: true, userMcp: true, subagents: true },
      settingSources: ['user', 'project', 'local'],
      settings: JSON.stringify({ autoMemoryEnabled: true, permissions: { additionalDirectories: ['/outside'] },
        sandbox: { enabled: false, allowUnsandboxedCommands: true, excludedCommands: ['python'], filesystem: { disabled: true, allowRead: ['/'] } } }),
      disallowedTools: ['Bash', 'Read(//**/.host-app/**)'],
    }, runtimeContext: { cwd: site } });
    expect(args).not.toContain('--add-dir');
    // The boundary holds in every permission mode; dontAsk would deny Edit/Write and MCP tools.
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('bypassPermissions');
    expect(args).not.toContain('*');
    expect(args).not.toContain('--tools'); // Native tool availability is unchanged.
    expect(args).not.toContain('Bash');
    expect(args).toContain('Read(//**/.host-app/**)');
    expect(args).not.toContain('--strict-mcp-config');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]!);
    expect(settings.autoMemoryEnabled).toBe(false);
    expect(settings.permissions).toMatchObject({ blockReadsOutsideWorkingDirectories: true, additionalDirectories: [] });
    expect(settings.sandbox.excludedCommands).toEqual([]);
    expect(settings.sandbox.filesystem.allowRead).not.toContain('/');
    expect(settings.sandbox.filesystem.disabled).not.toBe(true);
  });

  it('requires sandbox availability on macOS/Linux and records the native Windows exception', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const settings = JSON.parse(claudeFilesystemSettings({ options: { filesystemRoot: '/site', filesystemRuntimeReadPaths: ['/runtime/claude'] } }, {
        platform, homeDir: '/home/owner', tempDir: '/runtime/temp', uid: 501,
      }));
      expect(settings.sandbox.enabled).toBe(platform !== 'win32');
      expect(settings.sandbox.failIfUnavailable).toBe(platform !== 'win32');
      expect(settings.sandbox.allowUnsandboxedCommands).toBe(platform === 'win32');
      expect(settings.sandbox.filesystem).toEqual({ denyRead: ['/home/owner', '/tmp', '/private/tmp', '/runtime/temp'],
        allowRead: ['/site', '/site/.agent-runtime/tmp', '/home/owner/.gitconfig', '/home/owner/.config/git/config', '/runtime/claude'],
        allowWrite: ['/site', '/site/.agent-runtime/tmp'] });
      expect(settings.sandbox.network).toBeUndefined();
    }
  });
});

describe('explicit infrastructure exceptions', () => {
  it('allows only global git config reads under home, without a home write grant', () => {
    const settings = JSON.parse(claudeFilesystemSettings({ options: { filesystemRoot: '/site' } }, { homeDir: '/home/owner' }));
    const { allowRead, allowWrite, denyRead } = settings.sandbox.filesystem;
    expect(allowRead.filter((path: string) => path.startsWith('/home/owner'))).toEqual(['/home/owner/.gitconfig', '/home/owner/.config/git/config']);
    expect(allowWrite).not.toContain('/home/owner');
    expect(allowWrite).not.toContain('/home/owner/.gitconfig');
    expect(denyRead).toContain('/home/owner');
    expect(JSON.stringify(settings)).not.toContain('/home/owner/OUTSIDE_CANARY');
  });
  it('denies shared and other runs\' scratch while granting only this run\'s exact subtree', () => {
    const options = { filesystemRoot: '/site', filesystemTempDir: '/site/.agent-runtime/tmp-run', filesystemSharedTempRoots: ['/shared/login-temp'], filesystemRuntimeTempBase: '/var/tmp/jini-ABC123' };
    const settings = JSON.parse(claudeFilesystemSettings({ options }, { platform: 'darwin', uid: 501, tempDir: '/shared/host-temp' }));
    const { allowRead, allowWrite, denyRead } = settings.sandbox.filesystem;
    expect(denyRead).toEqual(expect.arrayContaining(['/tmp', '/private/tmp', '/shared/host-temp', '/shared/login-temp']));
    expect(allowWrite).toEqual(['/site', options.filesystemTempDir, '/var/tmp/jini-ABC123/claude-501', '/private/var/tmp/jini-ABC123/claude-501']);
    expect(allowRead).toEqual(expect.arrayContaining(['/var/tmp/jini-ABC123/claude-501', '/private/var/tmp/jini-ABC123/claude-501']));
    for (const path of ['/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp', '/tmp/claude-501', '/private/tmp/claude-501', '/tmp/jini-DEF456/claude-501', '/private/tmp/jini-DEF456/claude-501', '/var/tmp/jini-DEF456/claude-501', '/private/var/tmp/jini-DEF456/claude-501', '/shared/host-temp', '/shared/login-temp']) {
      expect(allowRead).not.toContain(path); expect(allowWrite).not.toContain(path);
    }
    expect(JSON.stringify(settings)).not.toContain('OUTSIDE_CANARY');
  });
});

describe('claude runtime temp exceptions stay narrow', () => {
  it.skipIf(process.platform === 'win32')('keeps the canonical var/tmp scratch outside every read deny and within 44 bytes for the real UID', () => {
    const base = join(realpathSync('/var/tmp'), 'jini-ABC123'); // Same six-byte suffix as mkdtemp.
    const scratch = join(base, `claude-${process.getuid!()}`);
    const settings = JSON.parse(claudeFilesystemSettings({ options: {
      filesystemRoot: '/site', filesystemRuntimeTempBase: base,
    } }));
    expect(settings.sandbox.filesystem.allowRead).toContain(scratch);
    expect(settings.sandbox.filesystem.allowWrite).toContain(scratch);
    expect(Buffer.byteLength(scratch)).toBeLessThanOrEqual(44);
    for (const denied of settings.sandbox.filesystem.denyRead as string[]) {
      const canonicalDeny = existsSync(denied) ? realpathSync(denied) : resolve(denied);
      expect(scratch).not.toBe(canonicalDeny);
      expect(scratch.startsWith(canonicalDeny.replace(/\/$/, '') + '/')).toBe(false);
    }
  });
  const atLimit = `/var/tmp/${'a'.repeat(24)}`; // 44 bytes including /claude-501.
  const cases = [
    { name: 'macOS missing run directory', platform: 'darwin', tempDir: '/var/folders/host', claudeTempDir: '', expected: [] },
    { name: 'Linux and WSL missing run directory', platform: 'linux', tempDir: '/run/user/501', claudeTempDir: '', expected: [] },
    { name: 'macOS short override', platform: 'darwin', tempDir: '/host/temp', claudeTempDir: '/var/tmp/custom', expected: ['/var/tmp/custom/claude-501', '/private/var/tmp/custom/claude-501'] },
    { name: 'canonical macOS override', platform: 'darwin', tempDir: '/host/temp', claudeTempDir: '/private/var/tmp/custom', expected: ['/var/tmp/custom/claude-501', '/private/var/tmp/custom/claude-501'] },
    { name: 'macOS var alias', platform: 'darwin', tempDir: '/host/temp', claudeTempDir: '/private/var/custom', expected: ['/var/custom/claude-501', '/private/var/custom/claude-501'] },
    { name: 'Linux short override', platform: 'linux', tempDir: '/run/user/501', claudeTempDir: '/scratch', expected: ['/scratch/claude-501'] },
    { name: '44 byte override', platform: 'linux', tempDir: '/run/user/501', claudeTempDir: atLimit, expected: [`${atLimit}/claude-501`] },
    { name: 'Windows exception', platform: 'win32', tempDir: '/host/temp', claudeTempDir: '/scratch', expected: [] },
  ] as const;
  it.each(cases)('$name', ({ platform, tempDir, claudeTempDir, expected }) => {
    const options = { filesystemRoot: '/site', filesystemRuntimeReadPaths: ['/runtime/bin'], filesystemSharedTempRoots: ['/login/temp'], filesystemRuntimeTempBase: claudeTempDir };
    const settings = JSON.parse(claudeFilesystemSettings({ options }, { platform, tempDir, homeDir: '/home/owner', uid: 501 }));
    const { allowRead, allowWrite, denyRead } = settings.sandbox.filesystem;
    expect(allowRead).toEqual(['/site', '/site/.agent-runtime/tmp', '/home/owner/.gitconfig', '/home/owner/.config/git/config', '/runtime/bin', ...expected]);
    expect(allowWrite).toEqual(['/site', '/site/.agent-runtime/tmp', ...expected]);
    expect(denyRead).toEqual(['/home/owner', '/tmp', '/private/tmp', tempDir, '/login/temp']);
    for (const denied of ['/home/owner', '/site-other', '/tmp/claude-*', '/tmp/claude-502', tempDir, claudeTempDir]) {
      expect(allowRead).not.toContain(denied); expect(allowWrite).not.toContain(denied);
    }
  });
  it.each([
    { platform: 'linux', base: `${atLimit}a` },
    { platform: 'linux', base: `/tmp/${'é'.repeat(15)}` },
    { platform: 'darwin', base: `/scratch/${'a'.repeat(40)}` },
  ] as const)('refuses an overlong $platform base instead of granting shared fallback scratch', ({ platform, base }) => {
    expect(() => claudeFilesystemSettings({ options: { filesystemRoot: '/site', filesystemRuntimeTempBase: base } }, {
      platform, uid: 501, tempDir: '/tmp',
    })).toThrow('44 bytes');
  });
  it('keeps UID zero exact and fails closed without valid Unix host facts', () => {
    const required = { options: { filesystemRoot: '/site', filesystemRuntimeTempBase: '/var/tmp/jini-ABC123' } };
    const facts = { platform: 'linux' as const, homeDir: '/home/owner', tempDir: '/tmp' };
    expect(JSON.parse(claudeFilesystemSettings(required, { ...facts, uid: 0 })).sandbox.filesystem.allowWrite).toEqual(['/site', '/site/.agent-runtime/tmp', '/var/tmp/jini-ABC123/claude-0']);
    for (const uid of [null, -1, 0.5, NaN]) expect(() => claudeFilesystemSettings(required, { ...facts, uid })).toThrow('Unix UID');
    expect(() => claudeFilesystemSettings({ options: { filesystemRoot: '/site', filesystemRuntimeTempBase: '../outside' } }, { ...facts, uid: 501 })).toThrow('absolute');
  });
  it.each(['/tmp/run', '/private/tmp/run', '/home/owner/run', '/host/temp/run', '/login/temp/run'])(
    'refuses scratch beneath read-denied %s instead of relying on a write grant', base => {
      expect(() => claudeFilesystemSettings({ options: {
        filesystemRoot: '/site', filesystemRuntimeTempBase: base, filesystemSharedTempRoots: ['/login/temp'],
      } }, { platform: 'linux', uid: 501, homeDir: '/home/owner', tempDir: '/host/temp' })).toThrow('read-denied');
    });
  it('refuses scratch beneath a realpath alias of a read-denied root', () => {
    const realpath = (path: string) => path === '/login-temp' ? '/var/tmp' : path;
    expect(() => claudeFilesystemSettings({ options: {
      filesystemRoot: '/site', filesystemRuntimeTempBase: '/var/tmp/jini-ABC123', filesystemSharedTempRoots: ['/login-temp'],
    } }, { platform: 'linux', uid: 501, homeDir: '/home/owner', tempDir: '/host/temp', realpath })).toThrow('read-denied');
  });
  it('rethrows a realpath failure other than ENOENT instead of treating the deny root as absent', () => {
    const realpath = (path: string) => {
      if (path === '/login-temp') throw Object.assign(new Error('EACCES: permission denied, realpath'), { code: 'EACCES' });
      return path;
    };
    expect(() => claudeFilesystemSettings({ options: {
      filesystemRoot: '/site', filesystemRuntimeTempBase: '/var/tmp/jini-ABC123', filesystemSharedTempRoots: ['/login-temp'],
    } }, { platform: 'linux', uid: 501, homeDir: '/home/owner', tempDir: '/host/temp', realpath })).toThrow('EACCES: permission denied, realpath');
  });
  it.each(['', '/runtime'])('preserves the effective child override %j through repeated policy builds', base => {
    const options = { filesystemRoot: '/site', filesystemTempDir: '/site/private-temp', filesystemRuntimeTempBase: base };
    const facts = { platform: 'linux' as const, homeDir: '/home/owner', tempDir: '/host/temp', uid: 501 };
    const settings = claudeFilesystemSettings({ options }, facts);
    const rebuilt = claudeFilesystemSettings({ options: { ...options, settings } }, facts);
    expect(rebuilt).toBe(settings);
    expect(JSON.parse(rebuilt).sandbox.filesystem.allowWrite).toEqual(['/site', '/site/private-temp', ...(base ? [`${base}/claude-501`] : [])]);
    expect(JSON.parse(rebuilt).sandbox.filesystem.denyRead).toContain('/host/temp');
  });
});

describe('personal configuration disclosure contract', () => {
  it('honors personal MCP ON while OFF and unspecified site grants stay strict', () => {
    const { site } = fixture();
    const contexts: RuntimeContext[] = [{ cwd: site }, { cwd: site, mcpJsonPath: join(site, '.mcp.jini.json') }];
    for (const runtimeContext of contexts) {
      for (const userMcp of [true, false, undefined]) {
        const args = claudeAgentDef.buildArgs({ prompt: 'hello', imagePaths: [] }, { runtimeContext, options: {
          filesystemRoot: site, cliParity: true, permissionMode: 'bypass', nativeToolAccess: true,
          nativeCapabilities: userMcp === undefined ? {} : { userMcp },
        } });
        expect(args.includes('--strict-mcp-config')).toBe(userMcp !== true);
        expect(args.join(' ')).not.toContain('OUTSIDE_CANARY');
      }
    }
  });
  it('excludes personal settings even with the owner toggle ON, without disabling tools', () => {
    const { site } = fixture();
    const args = claudeAgentDef.buildArgs({ prompt: 'hello', imagePaths: [] }, { options: {
      filesystemRoot: site, permissionMode: 'bypass', nativeToolAccess: true,
      nativeCapabilities: { userSettings: true }, settingSources: ['user', 'project', 'local'],
    }, runtimeContext: { cwd: site } });
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
    expect(args).not.toContain('--disable-slash-commands');
    expect(args.join(' ')).not.toContain('OUTSIDE_CANARY');
  });
});

// Stryker L3 (2026-10-25): version-floor edges on major/minor, the missing-executable catch, the
// strict version regex, and claudeFilesystemRuntimePaths had no test.
describe('Claude enforcement availability — floor edges and fail-open paths', () => {
  function executable() {
    const { base } = fixture();
    const launchPath = join(base, 'claude'); writeFileSync(launchPath, 'never executed');
    return launchPath;
  }
  it.each([
    ['1.99.999 (Claude Code)', false], ['2.0.999 (Claude Code)', false], ['2.1.0 (Claude Code)', false],
    ['2.2.0 (Claude Code)', true], ['2.10.0 (Claude Code)', true], ['10.0.0 (Claude Code)', true],
    ['  2.1.285 (Claude Code)  \n', true],
  ])('floor 2.1.285: %j → %s', async (stdout, expected) => {
    const probe = vi.fn().mockResolvedValue({ stdout, stderr: '' });
    await expect(assertClaudeFilesystemSupport({ agentId: 'claude', launchPath: executable(), env: {} }, { probe })).resolves.toBe(expected);
  });
  it.each(['v2.1.300 (Claude Code)', '2.1.300 (Claude Code) beta', '2.1.300 (Claude)', '2.1 (Claude Code)', '2.1.300  Claude Code'])(
    'treats non-official version text %j as unknown (undefined), after two probes', async stdout => {
      const probe = vi.fn().mockResolvedValue({ stdout, stderr: '' });
      await expect(assertClaudeFilesystemSupport({ agentId: 'claude', launchPath: executable(), env: {} }, { probe })).resolves.toBeUndefined();
      expect(probe).toHaveBeenCalledTimes(2);
    });
  it('a launch path that cannot be stat-ed is unknown (undefined) and never probed', async () => {
    const probe = vi.fn();
    const { base } = fixture();
    await expect(assertClaudeFilesystemSupport({ agentId: 'claude', launchPath: join(base, 'missing-claude'), env: {} }, { probe })).resolves.toBeUndefined();
    expect(probe).not.toHaveBeenCalled();
  });
  it.each(['openclaude', 'OpenClaude.exe', 'openclaude.cmd'])('%s is an unsupported fork', async name => {
    const probe = vi.fn();
    await expect(assertClaudeFilesystemSupport({ agentId: 'claude', launchPath: `/x/${name}`, env: {} }, { probe })).resolves.toBe(false);
    expect(probe).not.toHaveBeenCalled();
  });
  it('openclaudex is NOT the fork and is probed', async () => {
    const { base } = fixture();
    const launchPath = join(base, 'openclaudex'); writeFileSync(launchPath, 'x');
    const probe = vi.fn().mockResolvedValue({ stdout: '2.1.300 (Claude Code)', stderr: '' });
    await expect(assertClaudeFilesystemSupport({ agentId: 'claude', launchPath, env: {} }, { probe })).resolves.toBe(true);
  });
});

describe('claudeFilesystemRuntimePaths', () => {
  it.each(['cli.js', 'cli.mjs', 'cli.cjs'])('a JS entrypoint (%s) grants its package directory, via a symlinked launcher', name => {
    const { base } = fixture();
    const pkg = join(base, 'pkg'); mkdirSync(pkg);
    const entry = join(pkg, name); writeFileSync(entry, '');
    const launcher = join(base, 'claude'); symlinkSync(entry, launcher);
    expect(claudeFilesystemRuntimePaths({ launchPath: launcher }, {})).toEqual([launcher, realpathSync(pkg), realpathSync(process.execPath)]);
  });
  it.each(['claude', 'claude.json', 'cli.jsx'])('a native binary (%s) grants only itself, deduplicated', name => {
    const { base } = fixture();
    const bin = join(realpathSync(base), name); writeFileSync(bin, '');
    expect(claudeFilesystemRuntimePaths({ launchPath: bin }, {})).toEqual([bin, realpathSync(process.execPath)]);
  });
});

describe('launch-boundary and settings refusals (F3 coverage)', () => {
  it('refuses a filesystemRoot that is a file, with the specific reason', () => {
    const { site } = fixture();
    expect(() => validateFilesystemLaunch({ filesystemRoot: join(site, 'inside.txt'), cwd: site }, {})).toThrow('filesystemRoot must be a directory');
  });
  it('checks imagePaths when extraAllowedDirs is absent, and accepts neither', () => {
    const { site, outside } = fixture();
    expect(validateFilesystemLaunch({ filesystemRoot: site, cwd: site }, {})).toBe(realpathSync(site));
    expect(validateFilesystemLaunch({ filesystemRoot: site, cwd: site, imagePaths: ['inside.txt'] }, {})).toBe(realpathSync(site));
    expect(() => validateFilesystemLaunch({ filesystemRoot: site, cwd: site, imagePaths: [join(outside, 'outside-canary.txt')] }, {})).toThrow(`path '${relative(realpathSync(site), realpathSync(join(outside, 'outside-canary.txt')))}' resolves outside the allowed root`);
  });
  it.each(['[]', 'null', '"text"', '3'])('refuses host settings %s that are not a JSON object', settings => {
    expect(() => claudeFilesystemSettings({ options: { filesystemRoot: '/site', settings } }, { platform: 'linux', homeDir: '/h', tempDir: '/t' }))
      .toThrow('Host settings must be a JSON object');
  });
});

describe('local-full filesystem access level', () => {
  const home = '/home/owner';
  const local = (extra: Record<string, unknown> = {}, more: Parameters<typeof claudeFilesystemSettings>[0] extends infer R ? Partial<R> : never = {}) =>
    JSON.parse(claudeFilesystemSettings({ options: { filesystemRoot: '/site', filesystemAccess: 'local-full', ...extra }, ...more }, { platform: 'darwin', homeDir: home, tempDir: '/host/temp', uid: 501 }));

  it('leaves the default and an explicit restricted level byte-for-byte identical', () => {
    const base = { filesystemRoot: '/site' };
    const run = (options: object) => claudeFilesystemSettings({ options }, { platform: 'darwin', homeDir: home, tempDir: '/host/temp', uid: 501 });
    expect(run({ ...base, filesystemAccess: 'restricted' })).toBe(run(base));
    expect(JSON.parse(run(base)).permissions.blockReadsOutsideWorkingDirectories).toBe(true);
  });

  it('lifts the read, write, network and Mac-control limits', () => {
    const settings = local();
    expect(settings.permissions.blockReadsOutsideWorkingDirectories).toBe(false);
    expect(settings.sandbox.enabled).toBe(true);
    expect(settings.sandbox.filesystem.allowWrite).toEqual(['/']);
    expect(settings.sandbox.filesystem.allowRead).toBeUndefined();
    expect(settings.sandbox.filesystem.denyRead).not.toContain(home);
    expect(settings.sandbox.filesystem.denyRead).not.toContain('/tmp');
    expect(settings.sandbox.network).toEqual({ allowLocalBinding: true });
    expect(settings.sandbox.allowAppleEvents).toBe(true);
    expect(settings.sandbox.excludedCommands).toEqual(['open']);
    expect(settings.sandbox.filesystem.disabled).not.toBe(true);
  });

  it.each(LOCAL_FULL_SECRET_PATHS)('denies reading and writing %s in both layers', secret => {
    const settings = local();
    const path = resolve(home, secret);
    expect(settings.sandbox.filesystem.denyRead).toContain(path);
    expect(settings.sandbox.filesystem.denyWrite).toContain(path);
    for (const tool of ['Read', 'Edit', 'Write']) {
      expect(settings.permissions.deny).toEqual(expect.arrayContaining([`${tool}(/${path})`, `${tool}(/${path}/**)`]));
    }
  });

  it('names every required credential store', () => {
    for (const required of ['.ssh', '.aws', '.config/gcloud', '.azure', '.gnupg', '.okta', '.vault-token',
      '.terraform.d/credentials.tfrc.json', '.claude/.credentials*', '.claude/.device-keys.json']) {
      expect(LOCAL_FULL_SECRET_PATHS).toContain(required);
    }
  });

  it('write-denies settings, managed settings and the generated MCP config but still allows reading them', () => {
    const settings = local({}, { writeProtectedPaths: ['/site/.mcp.jini-run.json'] });
    const protectedPaths = ['/home/owner/.claude/settings.json', '/home/owner/.claude/settings.local.json',
      '/site/.claude/settings.json', '/site/.claude/settings.local.json', '/site/.mcp.json', '/site/.mcp.jini-run.json',
      '/Library/Application Support/ClaudeCode', '/etc/claude-code'];
    for (const path of protectedPaths) {
      expect(settings.sandbox.filesystem.denyWrite).toContain(path);
      expect(settings.permissions.deny).toEqual(expect.arrayContaining([`Edit(/${path})`, `Write(/${path})`]));
      expect(settings.sandbox.filesystem.denyRead).not.toContain(path);
      expect(settings.permissions.deny).not.toContain(`Read(/${path})`);
    }
  });

  it('keeps honouring host deny rules and is stable when rebuilt from its own output', () => {
    const host = JSON.stringify({ permissions: { deny: ['Read(//**/.host/**)'] } });
    const once = local({ settings: host });
    expect(once.permissions.deny).toContain('Read(//**/.host/**)');
    const again = local({ settings: JSON.stringify(once) });
    expect(again.permissions.deny).toEqual(once.permissions.deny);
    expect(again.sandbox).toEqual(once.sandbox);
  });

  it('unions sandbox restrictions by direction without accepting a host read exception', () => {
    const base = local().sandbox.filesystem;
    const settings = JSON.stringify({ sandbox: { filesystem: {
      denyRead: ['/host/private', '/host/private', '/home/owner/.ssh'],
      denyWrite: ['/host/frozen', '/site/.mcp.json'], allowRead: ['/home/owner/.ssh'],
    } } });
    const merged = local({ settings });
    expect(merged.sandbox.filesystem).toEqual({
      allowWrite: ['/'],
      denyRead: [...base.denyRead, '/host/private'],
      denyWrite: [...base.denyWrite, '/host/frozen'],
    });
    expect(local({ settings: JSON.stringify(merged) }).sandbox).toEqual(merged.sandbox);
  });

  it.each([{ denyRead: '/private' }, { denyWrite: [1] }, { denyRead: null }, { denyWrite: [' '] }])(
    'refuses malformed host sandbox denies %j', filesystem => {
      const settings = JSON.stringify({ sandbox: { filesystem } });
      expect(() => local({ settings })).toThrow('Host sandbox deny paths must be a list of nonempty strings');
    },
  );

  it('refuses local-full without a root or without a shell sandbox', () => {
    const options = { filesystemAccess: 'local-full' as const };
    expect(() => claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { options }))
      .toThrow('Local-full access requires a filesystem root');
    expect(() => claudeFilesystemSettings({ options: { ...options, filesystemRoot: '/site' } }, { platform: 'win32' }))
      .toThrow('Local-full access requires the Claude shell sandbox on macOS or Linux');
  });

  it('keeps the secret denies and the permission mode under bypass via buildArgs', () => {
    const { site } = fixture();
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { options: {
      filesystemRoot: site, filesystemAccess: 'local-full', permissionMode: 'bypass', disallowedTools: ['Read(//**/.host/**)'],
    }, runtimeContext: { cwd: site, mcpJsonPath: join(site, '.mcp.jini-run.json') } });
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('bypassPermissions');
    expect(args).toContain('Read(//**/.host/**)');
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]!);
    expect(settings.permissions.deny).toContain(`Edit(/${join(site, '.mcp.jini-run.json')}/**)`);
    expect(settings.permissions.blockReadsOutsideWorkingDirectories).toBe(false);
  });

  it('write-protects ~/.claude.json, which holds user-level MCP servers and allowed tools', () => {
    const settings = local();
    expect(settings.sandbox.filesystem.denyWrite).toContain('/home/owner/.claude.json');
    expect(settings.permissions.deny).toEqual(expect.arrayContaining(['Edit(//home/owner/.claude.json)', 'Write(//home/owner/.claude.json)']));
    expect(settings.sandbox.filesystem.denyRead).not.toContain('/home/owner/.claude.json');
  });

  it('denies the whole staged config dir for read and write in both layers', () => {
    const staged = '/var/folders/x/jini-claude-config-run1-AbC123';
    const settings = local({}, { stagedConfigDir: staged });
    expect(settings.sandbox.filesystem.denyRead).toContain(staged);
    expect(settings.sandbox.filesystem.denyWrite).toContain(staged);
    for (const tool of ['Read', 'Edit', 'Write']) {
      expect(settings.permissions.deny).toEqual(expect.arrayContaining([`${tool}(/${staged})`, `${tool}(/${staged}/**)`]));
    }
  });

  it('protects a relocated source config dir: credentials read+write, settings write only', () => {
    const settings = local({}, { sourceConfigDir: '/cfg/claude' });
    for (const name of ['.credentials.json', '.credentials*', '.device-keys.json']) {
      expect(settings.sandbox.filesystem.denyRead).toContain(`/cfg/claude/${name}`);
      expect(settings.sandbox.filesystem.denyWrite).toContain(`/cfg/claude/${name}`);
    }
    for (const name of ['settings.json', 'settings.local.json', 'settings*.json', '.claude.json']) {
      expect(settings.sandbox.filesystem.denyWrite).toContain(`/cfg/claude/${name}`);
      expect(settings.sandbox.filesystem.denyRead).not.toContain(`/cfg/claude/${name}`);
      expect(settings.permissions.deny).toContain(`Edit(//cfg/claude/${name})`);
    }
  });

  it('threads the staged and source config dirs from the runtime context through buildArgs', () => {
    const { site } = fixture();
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { options: { filesystemRoot: site, filesystemAccess: 'local-full' },
      runtimeContext: { cwd: site, stagedConfigDir: '/tmp-staged/jini-claude-config-r', sourceConfigDir: '/cfg/claude' } });
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]!);
    expect(settings.permissions.deny).toEqual(expect.arrayContaining(['Read(//tmp-staged/jini-claude-config-r/**)', 'Write(//cfg/claude/.credentials*)']));
  });

  it('adds no config-dir denies at the restricted level', () => {
    const { site } = fixture();
    const args = claudeAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { options: { filesystemRoot: site },
      runtimeContext: { cwd: site, stagedConfigDir: '/tmp-staged/x' } });
    expect(args[args.indexOf('--settings') + 1]).not.toContain('tmp-staged');
  });
});
