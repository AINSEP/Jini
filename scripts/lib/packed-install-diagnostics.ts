import { describeErrorForLog } from '../../packages/core/src/model-facing-tool-errors.js';

type NpmConfig = { readonly user: string; readonly global: string };
type NpmFailure = { readonly code?: string; readonly specifier?: string };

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
export function isolatedNpmArgs({ user, global }: NpmConfig, _optional = {}): string[] {
  if (user === global) throw new PackedInstallFailure({ code: 'NPM_CONFIG_DUPLICATE' });
  return [`--userconfig=${user}`, `--globalconfig=${global}`];
}

function npmSpecifier({ output }: { output: string }, _optional = {}): string | undefined {
  const hit = /(?:No matching version found for |(?:404|peer)[ \t]+['"]?)((?:@[a-z0-9._-]+\/)?[a-z0-9._-]+@[^\s'"<>]+)/imu.exec(output)?.[1];
  const token = hit?.replace(/\.$/u, '');
  if (!token || token.length > 120) return undefined;
  return /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+@[\w.+~^*<>=|:-]+$/iu.test(token) ? token : undefined;
}

/** Parse the diagnostic token and relevant package only. npm's other lines can quote secrets and paths. */
export function npmFailure({ output }: { output: string }, _optional = {}): NpmFailure {
  const bounded = output.slice(0, 8192) + '\n' + output.slice(-8192);
  const code = /^npm\s+(?:error|ERR!)\s+code\s+(E[A-Z0-9_]{1,39})\s*$/mu.exec(bounded)?.[1];
  if (!code && /(?:^|\n)double-loading config .* as "global", previously loaded as "user"/u.test(bounded)) {
    return { code: 'NPM_CONFIG_DUPLICATE' };
  }
  const specifier = npmSpecifier({ output: bounded });
  return { ...(code ? { code } : {}), ...(specifier ? { specifier } : {}) };
}

/** Keep only public relative paths, never local absolute paths or arbitrary stderr text. */
export function safeExport({ value }: { value: unknown }, _optional = {}): string {
  return typeof value === 'string' && /^\.(?:\/[\w@./*+~-]{1,240})?$/u.test(value) ? value : '(export unavailable)';
}

export function probeFailureDescription(
  { code, mode, specifier, subpath }: { code: unknown; mode: unknown; specifier?: unknown; subpath: unknown }, _optional = {},
): string {
  const entry = safeExport({ value: subpath });
  const kind = mode === 'asset' || mode === 'require' ? mode : 'import';
  const reason = typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/u.test(code) ? code : 'IMPORT_FAILED';
  // Probe output crosses a process boundary. Accept a bare package or an archive-relative path.
  const allowed = /^(?:\.{1,2}\/|@[\w.-]+\/)?[\w@-][\w.@-]*(?:\/[\w.@-]+)*$/u;
  const missing = typeof specifier === 'string' && specifier.length <= 200 && allowed.test(specifier) ? ` missing ${specifier}` : '';
  return `${entry} (${kind}): ${reason}${missing}`;
}

export function packedFailureDescription({ err }: { err: unknown }, _optional = {}): string {
  const label = describeErrorForLog({ err });
  if (!(err instanceof PackedInstallFailure)) return label;
  const detail = err.detail ? ` ${err.detail}` : '';
  return `${label} [${err.code}]${detail}`;
}
