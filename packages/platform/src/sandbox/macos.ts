import { constants } from 'node:fs';
import { access, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, posix } from 'node:path';
import { ProgramFailure } from '../process/bounded.js';
import { SandboxUnavailable, type Sandbox, type SandboxOptions, type SandboxScope } from './contracts.js';
import { checkStagingScope, resolveStagingScope } from './staging-scope.js';

const sandboxExec = '/usr/bin/sandbox-exec';

export interface MacSandboxOptions extends SandboxOptions {
  /** Additional absolute executable paths for Seatbelt. No adjacent files are added. */
  programs?: readonly string[];
  hidden?: readonly string[];
  launcher?: string;
  home?: string;
}

export function macSandbox(options: MacSandboxOptions = {}): Sandbox {
  const launcher = options.launcher ?? sandboxExec;
  const message = (options.label ?? 'The program') + ' requires a macOS sandbox. Seatbelt could not start it.';
  const ready = async () => {
    if (!posix.isAbsolute(launcher)) throw new SandboxUnavailable(message);
    try { await access(launcher, constants.X_OK); }
    catch { throw new SandboxUnavailable(message); }
  };
  return {
    ready,
    async wrap(launch, scope) {
      await ready();
      // realpath accepts relative paths, but launcher scope must be explicit.
      literal(launch.command);
      const program = await realpath(launch.command);
      const profile = macProfile(await profilePaths({ program, options, scope }));
      return { command: launcher, args: ['-p', profile, program, ...launch.args] };
    },
    refusal(error) {
      return error instanceof ProgramFailure && /(?:^sandbox-exec:|sandbox_apply|sandbox_init)/m.test(error.stderr) ? new SandboxUnavailable(message) : undefined;
    },
  };
}

async function profilePaths({ program, options, scope }: {
  program: string; options: MacSandboxOptions; scope: SandboxScope;
}): Promise<ProfilePaths> {
  const resolve = (path: string) => realpath(path).catch(() => path);
  const home = options.home ?? homedir();
  const resolved = options.policy === 'staging-only'
    ? await resolveStagingScope({ ...scope, work: options.work }, volumePath)
    : scope;
  const readable = await Promise.all(resolved.readable.map(resolve));
  // Program-only overrides must not implicitly expose adjacent files.
  if (!options.policy && !options.programFileOnly) readable.unshift(dirname(program));
  return {
    programs: await Promise.all((options.programs ?? []).map(path => {
      literal(path);
      return realpath(path);
    })),
    program, home: await resolve(home), hidden: await Promise.all((options.hidden ?? []).map(resolve)),
    readable, writable: await Promise.all(resolved.writable.map(resolve)),
    policy: options.policy, programFileOnly: options.programFileOnly,
    staging: resolved.staging && await realpath(resolved.staging), work: options.work && await resolve(options.work),
  };
}

/**
 * Folders whose files no job reads, besides home and configured private folders: every user's home, other apps' per-user
 * temporary files and caches, the shared temporary folder and mounted volumes. Real paths, as Seatbelt matches them.
 */
const hiddenRoots = ['/Users', '/private/var/folders', '/private/tmp', '/Volumes'] as const;

// Apple frameworks and dyld, including the OS libraries mounted from a Cryptex on newer macOS versions.
const systemReadFolders = [
  '/System/Library', '/usr/lib', '/private/var/db/dyld', '/System/Cryptexes/OS', '/System/Volumes/Preboot/Cryptexes/OS',
  // Shared fonts and color profiles, ICU, locale data and time zone data.
  '/Library/Fonts', '/Library/ColorSync', '/usr/share/icu', '/usr/share/locale', '/usr/share/zoneinfo', '/private/var/db/timezone',
];
const writeDevices = ['/dev/null', '/dev/zero', '/dev/dtracehelper'];
// dyld reads the root folder entry before any program starts, and /var, /tmp and /etc are links into /private
// that a path must pass through. Each is an exact literal, so nothing below them becomes readable.
const systemReadFiles = ['/', '/var', '/tmp', '/etc', ...writeDevices, '/dev/random', '/dev/urandom', '/private/etc/localtime'];

/** The paths one profile is built from; every one must be absolute. */
export type ProfilePaths = SandboxScope & {
  programs?: readonly string[];
  program: string; home: string; hidden: readonly string[]; policy?: SandboxOptions['policy']; work?: string | undefined; programFileOnly?: boolean | undefined;
};

/**
 * Seatbelt denies file reads by default. The program may read its executable, scoped job and install folders, and
 * system runtime files. Exact metadata reads let it resolve the parent folders. Later rules win, so the home and
 * data folders stay private even if they overlap a system read folder, with exceptions for the program and job.
 */
export function macProfile(paths: ProfilePaths) {
  const hidden = [paths.home, ...paths.hidden, ...hiddenRoots];
  const protectedParents = new Set([...hidden, ...ancestors(hidden)].map(volumePath));
  const readable = readFolders(paths, protectedParents);
  const programs = [...new Set([paths.program, ...(paths.programs ?? [])])];
  const metadata = ancestors([...programs, ...readable, ...paths.writable, ...systemReadFolders, ...systemReadFiles]);
  return [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    '(deny file-write*)',
    // `--version` has no writable folder, so only the devices are allowed.
    rule('allow file-write*', filters('subpath', paths.writable), filters('literal', writeDevices)),
    '(deny file-read*)',
    rule('allow file-read*', filters('subpath', systemReadFolders), filters('literal', systemReadFiles)),
    rule('deny file-read*', filters('subpath', hidden)),
    rule('allow file-read*', filters('subpath', readable), filters('literal', programs)),
    rule('allow file-read-metadata', filters('literal', metadata)),
    '(deny process-exec*)',
    rule('allow process-exec', filters('literal', programs)),
  ].join('\n');
}

function readFolders(paths: ProfilePaths, protectedParents: Set<string>): string[] {
  const install = paths.policy === 'staging-only' && !paths.programFileOnly ? [dirname(paths.program)] : [];
  const scoped = paths.policy === 'staging-only' ? stagingReads(paths) : paths.readable;
  return [...new Set([...install, ...scoped])].filter(path => !protectedParents.has(volumePath(path)));
}

function stagingReads(paths: ProfilePaths): string[] {
  checkStagingScope(paths, volumePath);
  return paths.staging ? [paths.staging] : [];
}

function rule(operation: string, ...clauses: string[]) {
  // Each caller supplies at least one fixed path filter to avoid broad rules.
  return '(' + [operation, ...clauses].filter(Boolean).join(' ') + ')';
}

function filters(kind: 'subpath' | 'literal', paths: readonly string[]) {
  return paths.map(path => '(' + kind + ' ' + literal(path) + ')').join(' ');
}

/** Treat the Data volume's two mount paths alike when ruling out a broad install folder. */
function volumePath(path: string) {
  return path.toLowerCase().replace(/^\/system\/volumes\/data(?=\/|$)/, '') || '/';
}

/** Every parent folder of `paths`, each once, from the nearest up to the root. */
function ancestors(paths: readonly string[]) {
  const found = new Set<string>();
  for (const path of paths) {
    for (let parent = dirname(path); !found.has(parent); parent = dirname(parent)) {
      found.add(parent);
      if (dirname(parent) === parent) break;
    }
  }
  return [...found];
}

/**
 * A Seatbelt string literal: backslashes and double quotes are escaped, so a path cannot end the string or start an
 * expression. A path must be absolute and free of control characters, which a literal cannot carry safely.
 */
export function literal(path: string) {
  if (!posix.isAbsolute(path) || hasControl(path)) throw new Error('A sandbox path must be absolute and have no control characters.');
  return '"' + path.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

/** Any C0 control or DEL, checked by code point so no control character sits in a regex. */
function hasControl(value: string) {
  return [...value].some(character => {
    const code = character.codePointAt(0) ?? 0;
    return code <= 0x1f || code === 0x7f;
  });
}
