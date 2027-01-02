import { join } from 'node:path';
import semver from 'semver';

type NpmConfig = { readonly user: string; readonly global: string };
type NpmFailure = { readonly code?: string; readonly specifier?: string; readonly conflict?: string };

export class PackedInstallFailure extends Error {
  readonly code: string;
  readonly detail: string | undefined;

  constructor({ code, detail }: { code: string; detail?: string }, options: ErrorOptions = {}) {
    super(code, options);
    this.code = code;
    this.detail = detail;
  }
}

/** npm refuses to load one file as both user and global config, even if it is empty. */
export function isolatedNpmArgs({ user, global }: NpmConfig): string[] {
  if (user === global) throw new PackedInstallFailure({ code: 'NPM_CONFIG_DUPLICATE' });
  return [`--userconfig=${user}`, `--globalconfig=${global}`];
}

/** pnpm takes the same two files as settings. It also reads its own global file, whose folder the caller moves with `pnpmEnv`. */
export function isolatedPnpmArgs({ user, global }: NpmConfig): string[] {
  return [`--config.userconfig=${user}`, `--config.globalconfig=${global}`];
}

/** An empty folder for the settings file that pnpm finds without an option. */
export function pnpmEnv({ scratch }: { scratch: string }): Record<string, string> {
  return { XDG_CONFIG_HOME: join(scratch, 'pnpm-config') };
}

function npmSpecifier({ output }: { output: string }): string | undefined {
  const hit = /(?:No matching version found for |(?:404|peer)[ \t]+['"]?)((?:@[a-z0-9._-]+\/)?[a-z0-9._-]+@[^\s'"<>]+)/imu.exec(output)?.[1];
  const token = hit?.replace(/\.$/u, '');
  if (!token || token.length > 120) return undefined;
  return /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+@[\w.+~^*<>=|:-]+$/iu.test(token) ? token : undefined;
}

function npmPeerConflict({ output }: { output: string }): string | undefined {
  const header = /^npm[ \t]+(?:error|ERR!)[ \t]+Could not resolve dependency:[ \t]*\r?$/mu.exec(output);
  if (!header) return undefined;
  // npm also describes the installed tree above this header. Only the peer immediately below it is the rejected request.
  const detail = output.slice(header.index + header[0].length);
  const wanted = /^\r?\nnpm[ \t]+(?:error|ERR!)[ \t]+peer(?:Optional)?[ \t]+((?:@[\w.-]+\/)?[\w.-]+)@"([^"\r\n]{1,100})" from ((?:@[\w.-]+\/)?[\w.-]+)@([\w.+-]{1,60})(?=\s|$)/u.exec(detail);
  if (!wanted?.[2] || !semver.validRange(wanted[2]) || !semver.valid(wanted[4] ?? '')) return undefined;
  return `${wanted[3]}@${wanted[4]} wants ${wanted[1]}@"${wanted[2]}"${foundPeerVersion({ output })}`;
}

function foundPeerVersion({ output }: { output: string }): string {
  const found = /^npm[ \t]+(?:error|ERR!)[ \t]+Found:[ \t]+((?:@[\w.-]+\/)?[\w.-]+)@([\w.+-]{1,60})(?=\s|$)/mu.exec(output);
  const version = found?.[2];
  return version && semver.valid(version) ? `; found ${found?.[1]}@${version}` : '';
}

/** Parse the diagnostic token and relevant package only. npm's other lines can quote secrets and paths. */
export function npmFailure({ output }: { output: string }): NpmFailure {
  const bounded = output.slice(0, 8192) + '\n' + output.slice(-8192);
  const code = /^npm\s+(?:error|ERR!)\s+code\s+(E[A-Z0-9_]{1,39})\s*$/mu.exec(bounded)?.[1];
  if (!code && /(?:^|\n)double-loading config .* as "global", previously loaded as "user"/u.test(bounded)) {
    return { code: 'NPM_CONFIG_DUPLICATE' };
  }
  if (code === 'ERESOLVE') {
    const conflict = npmPeerConflict({ output: bounded });
    return conflict ? { code, conflict } : { code };
  }
  const specifier = npmSpecifier({ output: bounded });
  return { ...(code ? { code } : {}), ...(specifier ? { specifier } : {}) };
}

/** pnpm writes its error code to either stream. As for npm, only the code and the package it names are kept. */
export function pnpmFailure({ output }: { output: string }): NpmFailure {
  const bounded = output.slice(0, 8192) + '\n' + output.slice(-8192);
  const code = /^[^\S\n]*(?:\[?ERROR\]?[^\S\n]+)?(ERR_PNPM_[A-Z0-9_]{1,60})\b/mu.exec(bounded)?.[1];
  const missing = /^((?:@[a-z0-9._-]+\/)?[a-z0-9._-]{1,120}) is not in the npm registry/mu.exec(bounded)?.[1];
  const specifier = npmSpecifier({ output: bounded }) ?? missing;
  return { ...(code ? { code } : {}), ...(specifier ? { specifier } : {}) };
}

/** Keep only public relative paths, never local absolute paths or arbitrary stderr text. */
export function safeExport({ value }: { value: unknown }): string {
  return typeof value === 'string' && /^\.(?:\/[\w@./*+~-]{1,240})?$/u.test(value) ? value : '(export unavailable)';
}

/** Probe diagnostics may name only a bare package or an archive-relative path. */
export function safeProbeSpecifier({ value }: { value: unknown }): string | undefined {
  const allowed = /^(?:\.{1,2}\/|@[\w.-]+\/)?[\w@-][\w.@-]*(?:\/[\w.@-]+)*$/u;
  return typeof value === 'string' && value.length <= 200 && allowed.test(value) ? value : undefined;
}

export type ProbeFailure = { subpath: string; code: string; peer?: string; specifier?: string; present?: boolean; mode: string };

export function probeFailureDescription(
  { code, mode, specifier, subpath }: { code: unknown; mode: unknown; specifier?: unknown; subpath: unknown },
): string {
  const entry = safeExport({ value: subpath });
  const kind = mode === 'asset' || mode === 'require' || mode === 'browser' ? mode : 'import';
  const reason = typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/u.test(code) ? code : 'IMPORT_FAILED';
  // Probe output crosses a process boundary. Accept a bare package or an archive-relative path.
  const target = safeProbeSpecifier({ value: specifier }) ?? entry;
  const context = reason === 'ERR_MODULE_NOT_FOUND' || reason === 'MODULE_NOT_FOUND' ? 'missing' : 'while loading';
  return `${entry} (${kind}): ${reason} ${context} ${target}`;
}
