import { lstatSync, realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { createGuardedFileReader, createNodeGuardedReaderFilesystem } from '@jini-ai/platform/fs/guarded-reader';
import { CLAUDE_FILESYSTEM_VERSION_FLOOR } from './defs/claude/filesystem-version.js';
import { execAgentFile } from './invocation.js';
import type { RuntimeBuildOptions } from '@jini-ai/core/contracts/agents';

/** Canonical host directory and attachment grants, checked again after image augmentation.
 * Throws before spawn on missing/non-directory roots, conflicting cwd, traversal or symlinks.
 * Reuses the platform reader's containment owner; O(n) filesystem checks for n supplied paths.
 */
export function validateFilesystemLaunch(required: {
  filesystemRoot: string; cwd: string; extraAllowedDirs?: readonly string[]; imagePaths?: readonly string[];
}, _optional = {}): string {
  if (!isAbsolute(required.filesystemRoot)) throw new Error('filesystemRoot must be an absolute directory');
  const root = canonical(required.filesystemRoot);
  if (!statSync(root).isDirectory()) throw new Error('filesystemRoot must be a directory');
  if (canonical(required.cwd) !== root) throw new Error('Working directory must equal filesystemRoot');
  const reader = createGuardedFileReader({ rootPath: root, filesystem: createNodeGuardedReaderFilesystem({}),
    denyRules: { segments: new Set(), filenamePatterns: [] },
    limits: { maxFileBytes: 1, binarySniffBytes: 1, maxListedFiles: 1, maxWalkDepth: 32, maxWalkEntries: 1 },
  });
  for (const path of [...(required.extraAllowedDirs ?? []), ...(required.imagePaths ?? [])]) {
    // Canonicalize first: root is a realpath, so a symlinked component such as macOS /var would
    // otherwise make every in-site path look outside. A broken link throws here and is refused.
    reader.resolve({ relativePath: relative(root, canonical(resolve(required.cwd, path))) || '.' });
  }
  return root;
}

/** Owner-picked folders granted read-only beside the site (owner 2026-10-27). Unlike
 * extraAllowedDirs these lie OUTSIDE the site, so containment is replaced by refusals: a symlinked
 * folder, `/`, home or any ancestor of home, the site, anything inside it or any ancestor of it.
 * @returns Canonical directories. @throws Before spawn on the first refused path. O(n) stat/realpath.
 */
export function validateReadOnlyExtraDirs(required: { filesystemRoot: string; dirs: readonly string[] }, {
  homeDir = homedir(),
}: { homeDir?: string } = {}): string[] {
  const site = canonical(required.filesystemRoot);
  const home = canonical(homeDir);
  return required.dirs.map((dir) => {
    if (!isAbsolute(dir)) throw new Error('Read-only directory must be absolute');
    if (lstatSync(dir).isSymbolicLink()) throw new Error('Read-only directory must not be a symlink');
    const real = canonical(dir);
    if (!statSync(real).isDirectory()) throw new Error('Read-only directory must be a directory');
    if ([home, site].some(path => isSameOrInside({ path, dir: real })) || isSameOrInside({ path: real, dir: site })) {
      throw new Error('Read-only directory must not contain home or the site, nor lie inside the site');
    }
    return real;
  });
}

/** Whether `path` equals `dir` or lies beneath it. `/` contains everything. Pure, O(p). */
function isSameOrInside({ path, dir }: { path: string; dir: string }, _optional = {}): boolean {
  return path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

function canonical(path: string): string {
  return process.platform === 'win32' ? realpathSync.native(path) : realpathSync(path);
}

/** Create one executor's probe cache; no filesystem access until the returned probe is called.
 * Cache concurrent and subsequent launches by executable identity for that executor's lifetime
 * so repeated launches do not spawn redundant metadata probes or share another host's evidence.
 * @returns The support check bound to an empty cache. @complexity O(1) allocation.
 * @example const verify = createClaudeFilesystemSupportProbe({});
 */
export function createClaudeFilesystemSupportProbe(_required: Record<string, never>, _options = {}): typeof assertClaudeFilesystemSupport {
  const cache = new Map<string, Promise<boolean | undefined>>();
  return (required, options = {}) => assertClaudeFilesystemSupport(required, { ...options, cache });
}

/** OpenClaude can be selected by the Claude definition but cannot enforce Claude Code policy. */
export function isOpenClaudeExecutable({ launchPath }: { launchPath: string }): boolean {
  return /^openclaude(?:\.|$)/i.test(basename(launchPath));
}

/** Probe official CLI enforcement, retrying uncertain evidence once without logging its values.
 * The 2.1.285 floor covers native read blocking and admin-required sandbox locks.
 * https://code.claude.com/docs/en/sandboxing#repository-settings-under-an-admin-required-sandbox
 * The first refusal the evidence can prove, in the order that decides the most specific message,
 * used to depend on the caller knowing which CLI it was probing. A `false` probe means either
 * "not the Claude CLI" or "this Claude CLI is too old"; the agent id is what told those apart.
 * The local-access declaration now carries that distinction for launch admission.
 * True means supported, false means known unsupported, undefined means apply settings optimistically.
 * Local-full preflight additionally distinguishes an unsupported Claude implementation.
 * O(1) metadata I/O and at most two bounded subprocesses per cache slot. Standalone calls
 * probe independently; executors bind a cache with createClaudeFilesystemSupportProbe.
 */
export async function assertClaudeFilesystemSupport(required: {
  agentId: string; launchPath: string; env: NodeJS.ProcessEnv;
}, { probe = execAgentFile, cache = new Map() }: {
  probe?: typeof execAgentFile; cache?: Map<string, Promise<boolean | undefined>>;
} = {}): Promise<boolean | void> {
  if (required.agentId !== 'claude' || isOpenClaudeExecutable(required)) return false;
  let key: string;
  try { key = `${realpathSync(required.launchPath)}:${statSync(required.launchPath).mtimeMs}`; }
  catch { return undefined; }
  let pending = cache.get(key);
  if (!pending) {
    pending = probeFilesystemSupport({ ...required, probe }, {});
    cache.set(key, pending);
  }
  return pending;
}

/** Unknown/failed evidence is retried with a longer budget; no diagnostic includes CLI output.
 * O(1), at most 20 seconds across both probes; no subprocess output escapes this boundary.
 */
async function probeFilesystemSupport(required: {
  launchPath: string; env: NodeJS.ProcessEnv; probe: typeof execAgentFile;
}, _optional = {}): Promise<boolean | undefined> {
  for (const timeout of [5000, 15000]) {
    try {
      const { stdout } = await required.probe({ command: required.launchPath, args: ['--version'] }, {
        options: { env: required.env, timeout },
      });
      const version = /^(\d+)\.(\d+)\.(\d+)\s+\(Claude Code\)\s*$/.exec(String(stdout).trim());
      if (version) return supportedClaudeVersion({ version }, {});
    } catch { /* Retry once; uncertainty must not remove the owner's ability to launch. */ }
  }
  return undefined;
}

/** Compare the already parsed official version tuple against the enforcement floor. Pure, O(1). */
function supportedClaudeVersion({ version }: { version: RegExpExecArray }, _optional = {}): boolean {
  const major = Number(version[1]), minor = Number(version[2]), patch = Number(version[3]);
  const [minimumMajor, minimumMinor, minimumPatch] = CLAUDE_FILESYSTEM_VERSION_FLOOR;
  if (major !== minimumMajor) return major > minimumMajor;
  if (minor !== minimumMinor) return minor > minimumMinor;
  return patch >= minimumPatch;
}

/** Runtime assets under a denied home remain readable, never writable. Native installs need the
 * binary; npm installs also need their adjacent package resources. O(1), canonical filesystem I/O.
 */
export function claudeFilesystemRuntimePaths(required: { launchPath: string }, _optional = {}): readonly string[] {
  const executable = realpathSync(required.launchPath);
  const assets = /\.[cm]?js$/.test(executable) ? dirname(executable) : executable;
  return [...new Set([resolve(required.launchPath), assets, realpathSync(process.execPath)])];
}

/** Both access levels require object settings so host hooks and denies can be merged. */
function parseHostFilesystemSettings({ options }: { options: RuntimeBuildOptions }, _optional = {}): Record<string, unknown> {
  const parsed = options.settings ? JSON.parse(options.settings) as Record<string, unknown> : {};
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Host settings must be a JSON object');
  return parsed;
}

/** Host settings override widening fields even when a Full CLI grant is enabled.
 * Personal/project layers are excluded separately. Preserve host hooks and secret denies.
 * Phase 1 leaves network policy unconfigured; the CLI's sandbox network defaults still apply.
 * https://code.claude.com/docs/en/permissions#working-directories
 * O(s + r * t) for s host settings bytes, r scratch aliases and t deny roots, with injectable
 * realpath lookups; errors reject malformed settings, inaccessible or read-denied scratch.
 * @example claudeFilesystemSettings({ options: { filesystemRoot: '/site' } }, { platform: 'darwin', uid: 501 })
 */
export function claudeFilesystemSettings(required: { options: RuntimeBuildOptions; writeProtectedPaths?: readonly string[]; stagedConfigDir?: string; sourceConfigDir?: string }, {
  platform = process.platform, homeDir = homedir(), tempDir = tmpdir(), uid, realpath = realpathSync,
}: { platform?: NodeJS.Platform; homeDir?: string; tempDir?: string; uid?: number | null | undefined; realpath?: (path: string) => string } = {}): string {
  const { options } = required;
  const runtimeTempPaths = claudeRuntimeTempPaths({ options, platform }, { uid, realpath });
  const settings = parseHostFilesystemSettings({ options });
  const permissions = settings.permissions as Record<string, unknown> | undefined;
  if (options.filesystemAccess === 'local-full') {
    if (platform === 'win32') throw new Error('Local-full access requires the Claude shell sandbox on macOS or Linux');
    return JSON.stringify(localFullSettings({ options, settings, writeProtectedPaths: required.writeProtectedPaths ?? [],
      configDirs: { staged: required.stagedConfigDir, source: required.sourceConfigDir } },
      { platform, homeDir }));
  }
  const readOnlyDirs = expressibleReadOnlyDirs({ options }, {});
  return JSON.stringify({ ...settings, autoMemoryEnabled: false,
    permissions: { ...permissions, blockReadsOutsideWorkingDirectories: true, additionalDirectories: readOnlyDirs,
      ...readOnlyEditDenies({ permissions, readOnlyDirs }, {}) },
    sandbox: { enabled: platform !== 'win32', failIfUnavailable: platform !== 'win32',
      allowUnsandboxedCommands: platform === 'win32', excludedCommands: [],
      filesystem: filesystemSandboxPaths({ options, homeDir, tempDir, runtimeTempPaths, readOnlyDirs }, { realpath }),
    },
  });
}

/** Picked folders a permission rule can name literally. A gitignore-pattern or rule-syntax
 * character (`* ? [ ] \ ( )`) would turn the Edit deny into a different pattern, so such a folder
 * gets no native grant at all; the host's own file tools still reach it. Pure, O(n).
 */
function expressibleReadOnlyDirs({ options }: { options: RuntimeBuildOptions }, _optional = {}): string[] {
  return (options.filesystemReadOnlyDirs ?? []).filter(dir => !/[*?[\]\\()]/.test(dir));
}

/** A working directory is editable in every permission mode unless denied; deny rules hold even
 * in bypassPermissions and cover Edit, Write and NotebookEdit. Merged without duplicates so a
 * rebuild from this function's own output is identical. Pure, O(d + n).
 */
function readOnlyEditDenies({ permissions, readOnlyDirs }: {
  permissions: Record<string, unknown> | undefined; readOnlyDirs: readonly string[];
}, _optional = {}): { deny?: string[] } {
  if (readOnlyDirs.length === 0) return {};
  const hostDenies = Array.isArray(permissions?.deny) ? permissions.deny as string[] : [];
  return { deny: [...new Set([...hostDenies, ...readOnlyDirs.map(dir => `Edit(/${dir}/**)`)])] };
}

/** Exact scratch subtree inside the executor's private per-run CLAUDE_CODE_TMPDIR.
 * Missing bases grant nothing; long bases are refused so Bash cannot fall back to shared scratch.
 * Resolve the existing base, since Claude creates its UID child only after settings are built.
 * O(p) time/space for p path bytes plus one injected lookup; inaccessible bases and invalid
 * Unix host facts throw before policy generation. A not-yet-created base keeps its literal grant.
 */
function claudeRuntimeTempPaths({ options, platform }: {
  options: RuntimeBuildOptions; platform: NodeJS.Platform;
}, { uid, realpath = realpathSync }: { uid?: number | null | undefined; realpath?: (path: string) => string } = {}): string[] {
  if (platform === 'win32') return [];
  const base = options.filesystemRuntimeTempBase;
  if (!base) return [];
  if (!isAbsolute(base)) throw new Error('Runtime temp base must be absolute');
  const runtimeTemp = resolve(base, `claude-${requireUnixUid({}, { uid })}`);
  const paths = claudeTempAliases({ path: runtimeTemp, platform }, {});
  try {
    paths.push(resolve(realpath(base), basename(runtimeTemp)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (paths.some(path => Buffer.byteLength(path) > 44)) throw new Error('Runtime temp path must not exceed 44 bytes');
  return [...new Set(paths)];
}

/** The host UID that names Claude's scratch subtree; fails closed rather than granting a guessed path. O(1). */
function requireUnixUid(_required = {}, { uid = process.getuid?.() }: { uid?: number | null | undefined } = {}): number {
  if (!Number.isSafeInteger(uid) || uid! < 0) throw new Error('Runtime temp policy requires a Unix UID');
  return uid!;
}

/** Preserve macOS's lexical and /private spellings without filesystem I/O. Pure, O(p) path bytes. */
function claudeTempAliases({ path, platform }: { path: string; platform: NodeJS.Platform }, _optional = {}): string[] {
  if (platform !== 'darwin') return [path];
  const unprefixed = path.replace(/^\/private\/(?=tmp\/|var\/)/, '/');
  return /^\/(?:tmp|var)\//.test(unprefixed) ? [unprefixed, `/private${unprefixed}`] : [path];
}

/** Build explicit filesystem exceptions; shared temp and the rest of home remain denied.
 * Claude's exact scratch subtree in the executor-created per-run directory is a read/write
 * infrastructure exception so Bash can track cwd. Shared and other runs' scratch stay denied.
 * Read denies also restrict create/unlink; reject overlapping scratch rather than widen reads.
 * O(r * t) containment checks for r scratch aliases and t deny roots, plus t realpath lookups.
 */
function filesystemSandboxPaths({ options, homeDir, tempDir, runtimeTempPaths, readOnlyDirs }: {
  options: RuntimeBuildOptions; homeDir: string; tempDir: string; runtimeTempPaths: readonly string[]; readOnlyDirs: readonly string[];
}, { realpath = realpathSync }: { realpath?: (path: string) => string } = {}) {
  const privateTemp = options.filesystemTempDir ?? resolve(options.filesystemRoot!, '.agent-runtime', 'tmp');
  const sharedTempRoots = [...new Set(['/tmp', '/private/tmp', tempDir, ...(options.filesystemSharedTempRoots ?? [])])];
  const denyRead = [homeDir, ...sharedTempRoots];
  if (runtimeTempPaths.length > 0) {
    const deniedPaths = denyRead.flatMap(dir => {
      try { return [dir, realpath(dir)]; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return [dir];
      }
    });
    if (runtimeTempPaths.some(path => deniedPaths.some(dir => isSameOrInside({ path, dir }, {})))) {
      throw new Error('Runtime temp path must not be inside a read-denied directory');
    }
  }
  return { denyRead,
    // Owner 2026-10-23: git config is a read-only infrastructure exception, never all of home.
    allowRead: [options.filesystemRoot!, privateTemp, resolve(homeDir, '.gitconfig'),
      resolve(homeDir, '.config/git/config'), ...(options.filesystemRuntimeReadPaths ?? []), ...runtimeTempPaths, ...readOnlyDirs],
    allowWrite: [options.filesystemRoot!, privateTemp, ...runtimeTempPaths],
    // Additional working directories are sandbox-writable by default; the picked folder never is.
    ...(readOnlyDirs.length > 0 ? { denyWrite: [...readOnlyDirs] } : {}) };
}

/** Home-relative credential stores that stay unreadable AND unwritable at the `local-full` level.
 * One list feeds both the permission deny rules (built-in file tools) and the sandbox deny lists
 * (Bash and its children). Entries may be globs; every entry also covers its subtree.
 */
export const LOCAL_FULL_SECRET_PATHS: readonly string[] = [
  '.ssh', '.aws', '.config/gcloud', '.azure', '.gnupg', '.okta', '.vault-token',
  '.terraform.d/credentials.tfrc.json', '.terraformrc', '.terraform.rc',
  '.claude/.credentials.json', '.claude/.credentials*', '.claude/.device-keys.json',
];

/** Home-relative Claude settings files; also denied writes, since the secret denies live in them. */
const LOCAL_FULL_HOME_SETTINGS = ['.claude/settings.json', '.claude/settings.local.json', '.claude.json'] as const;
/** Credential and settings names inside a relocated config dir (`CLAUDE_CONFIG_DIR`). */
const LOCAL_FULL_CONFIG_DIR_SECRETS = ['.credentials.json', '.credentials*', '.device-keys.json'] as const;
const LOCAL_FULL_CONFIG_DIR_SETTINGS = ['settings.json', 'settings.local.json', 'settings*.json', '.claude.json'] as const;
/** Same files under the working root. */
const LOCAL_FULL_PROJECT_SETTINGS = ['.claude/settings.json', '.claude/settings.local.json', '.mcp.json'] as const;
/** System locations Claude Code reads managed settings from (macOS, then Linux). */
const LOCAL_FULL_MANAGED_SETTINGS = ['/Library/Application Support/ClaudeCode', '/etc/claude-code'] as const;

/** Permission rule specifier for an absolute path: `//` anchors it to the filesystem root. Pure, O(p). */
function absoluteRule({ path }: { path: string }, _optional = {}): string {
  return `/${path.startsWith('/') ? path : `/${path}`}`;
}

/** Deny rules for each tool over a path and its subtree. Pure, O(t * p). */
function denyRules({ tools, paths }: { tools: readonly string[]; paths: readonly string[] }, _optional = {}): string[] {
  return paths.flatMap(path => tools.flatMap(tool => [`${tool}(${absoluteRule({ path })})`, `${tool}(${absoluteRule({ path })}/**)`]));
}

/** Preserve each host sandbox restriction in its own direction. Do not forward allowRead,
 * which could reopen a credential subtree. Invalid path lists must fail before launch.
 * Pure, O(n) in the combined path count. */
function sandboxDenies({ required, host }: { required: readonly string[]; host: unknown }, _optional = {}): string[] {
  if (host === undefined) return [...required];
  if (!Array.isArray(host) || host.some(path => typeof path !== 'string' || !path.trim())) {
    throw new Error('Host sandbox deny paths must be a list of nonempty strings');
  }
  return [...new Set([...required, ...host])];
}

/** The `local-full` access level: an owner-only local chat gets the whole machine except credentials.
 * Reads and writes are open, network is not filtered by this policy and local ports may bind, and
 * `open`/`osascript` work. Secret paths stay denied read and write; the agent's own settings and MCP
 * config stay write-denied because the secret denies live in them. Deny rules hold in every
 * permission mode including bypassPermissions and cover the built-in file tools; the sandbox
 * (mandatory, like the strict level) covers Bash and its children. Host deny rules are preserved.
 * `filesystemReadOnlyDirs` is moot here: reads and writes are already open.
 * Pure, O(s + h) for s secret paths and h host deny rules.
 */
function localFullSettings({ options, settings, writeProtectedPaths, configDirs }: {
  options: RuntimeBuildOptions; settings: Record<string, unknown>; writeProtectedPaths: readonly string[];
  configDirs: { staged: string | undefined; source: string | undefined };
}, { platform, homeDir }: { platform: NodeJS.Platform; homeDir: string }): Record<string, unknown> {
  const permissions = settings.permissions as Record<string, unknown> | undefined;
  // The staged per-run config dir may hold a copied login credential: deny it whole. The CLI process
  // itself is not bound by tool deny rules or the Bash sandbox (strict mode already denies the shared
  // temp dir it lives in), so it still reads it. A source dir moved off ~/.claude gets the same treatment as ~/.claude.
  const source = configDirs.source;
  const secrets = [...new Set([...LOCAL_FULL_SECRET_PATHS.map(path => resolve(homeDir, path)),
    ...(configDirs.staged ? [resolve(configDirs.staged)] : []),
    ...(source ? LOCAL_FULL_CONFIG_DIR_SECRETS.map(name => resolve(source, name)) : [])])];
  const writeProtected = [...new Set([
    ...LOCAL_FULL_HOME_SETTINGS.map(path => resolve(homeDir, path)),
    ...(source ? LOCAL_FULL_CONFIG_DIR_SETTINGS.map(name => resolve(source, name)) : []),
    ...(options.filesystemRoot ? LOCAL_FULL_PROJECT_SETTINGS.map(path => resolve(options.filesystemRoot!, path)) : []),
    ...LOCAL_FULL_MANAGED_SETTINGS, ...writeProtectedPaths,
  ])];
  const hostDenies = Array.isArray(permissions?.deny) ? permissions.deny as string[] : [];
  const deny = [...new Set([...hostDenies,
    ...denyRules({ tools: ['Read', 'Edit', 'Write'], paths: secrets }),
    ...denyRules({ tools: ['Edit', 'Write'], paths: writeProtected })])];
  return { ...settings, autoMemoryEnabled: false,
    permissions: { ...permissions, blockReadsOutsideWorkingDirectories: false, additionalDirectories: [], deny },
    sandbox: localFullSandbox({ settings, secrets, writeProtected, platform }),
  };
}

/** Merge host network and filesystem restrictions without inheriting sandbox exemptions. */
function localFullSandbox({ settings, secrets, writeProtected, platform }: {
  settings: Record<string, unknown>; secrets: readonly string[]; writeProtected: readonly string[]; platform: NodeJS.Platform;
}, _optional = {}) {
  const hostSandbox = settings.sandbox as Record<string, unknown> | undefined;
  const hostFilesystem = hostSandbox?.filesystem as Record<string, unknown> | undefined;
  const hostNetwork = hostSandbox?.network as Record<string, unknown> | undefined;
  return { enabled: platform !== 'win32', failIfUnavailable: platform !== 'win32',
      allowUnsandboxedCommands: platform === 'win32',
      // `open` hands a path or URL to Launch Services, which a Seatbelt child cannot reach.
      excludedCommands: platform === 'darwin' ? ['open'] : [],
      // `osascript` stays sandboxed (so `do shell script` inherits the secret denies); this only lets it send Apple Events.
      ...(platform === 'darwin' ? { allowAppleEvents: true } : {}),
      network: { ...hostNetwork, allowLocalBinding: true },
      // No allowRead: it would re-allow paths inside denyRead.
      filesystem: { allowWrite: ['/'],
        denyRead: sandboxDenies({ required: secrets, host: hostFilesystem?.denyRead }),
        denyWrite: sandboxDenies({ required: [...secrets, ...writeProtected], host: hostFilesystem?.denyWrite }) },
    };
}
