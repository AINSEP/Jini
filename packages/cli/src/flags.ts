/**
 * @module flags
 *
 * Generic `argv` → flags parsing, ported from OD's `apps/daemon/src/cli.ts`
 * `parseFlags`/`positionalArgs`/`collectCliPositionals` (see `archived provenance ledger`).
 * Zero product nouns: callers declare which `--flag` names take a string
 * value, and get back a flat map plus the leftover
 * positional tokens.
 */

/** A declared flag's string value. */
export type FlagValue = string;

/** The parsed `--flag`/`--flag=value` map produced by {@link parseFlags}. */
export type ParsedFlags = Record<string, FlagValue>;

export interface ParseFlagsOptions {
  /** Flag names (without leading `--`) that always consume the next token as a string value. */
  string?: ReadonlySet<string>;
}

/**
 * Parse declared string flags, rejecting unknown flags and missing values.
 * Non-flag tokens are skipped; use positionalArgs to collect them.
 */
export function parseFlags({ argv }: { argv: readonly string[] }, opts: ParseFlagsOptions = {}): ParsedFlags {
  const stringFlags = opts.string ?? new Set<string>();
  const out: ParsedFlags = {};

  for (let i = 0; i < argv.length; i++) {
    // Loop is bounded by argv.length, so this index is always in range —
    // noUncheckedIndexedAccess types it as possibly-undefined regardless.
    const a = argv[i]!;
    if (!a.startsWith('--')) continue;

    const { key, inlineValue } = splitFlagToken({ token: a });
    if (!stringFlags.has(key)) {
      throw new Error(`unknown flag: --${key}. Run with --help for the list of accepted flags.`);
    }
    const { value, consumesNext } = resolveFlagValue({ key, inlineValue, next: argv[i + 1] });
    out[key] = value;
    if (consumesNext) i++;
  }
  return out;
}

/** Split a `--key` / `--key=value` token; `inlineValue` is everything after the first `=`, if any. */
export function splitFlagToken({ token }: { token: string }): { key: string; inlineValue: string | undefined } {
  const eq = token.indexOf('=');
  return eq >= 0 ? { key: token.slice(2, eq), inlineValue: token.slice(eq + 1) } : { key: token.slice(2), inlineValue: undefined };
}

/** Declared string flags take an inline value or the next token, even when it looks like a flag. */
function resolveFlagValue(
  { key, inlineValue, next }: { key: string; inlineValue: string | undefined; next: string | undefined },
): { value: FlagValue; consumesNext: boolean } {
  if (inlineValue !== undefined) return { value: inlineValue, consumesNext: false };
  if (next === undefined) throw new Error(`flag --${key} requires a value`);
  return { value: next, consumesNext: true };
}

export interface PositionalArgsOptions {
  /** String-valued flag names whose value token must be skipped, not collected as a positional. */
  string?: ReadonlySet<string>;
}

/**
 * Collect every non-flag token from `argv`, skipping the value token that
 * follows a known string flag (so `od run start --project p1 foo` yields
 * `['foo']`, not `['p1', 'foo']`).
 */
export function positionalArgs({ argv }: { argv: readonly string[] }, opts: PositionalArgsOptions = {}): string[] {
  const stringFlags = opts.string ?? new Set<string>();
  const out: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    // Loop is bounded by argv.length, so this index is always in range —
    // noUncheckedIndexedAccess types it as possibly-undefined regardless.
    const a = argv[i]!;
    if (!a.startsWith('--')) {
      out.push(a);
    } else {
      if (positionalFlagConsumesNext(a, stringFlags)) i++;
    }
  }
  return out;
}

function positionalFlagConsumesNext(token: string, stringFlags: ReadonlySet<string>): boolean {
  const { key, inlineValue } = splitFlagToken({ token });
  return inlineValue === undefined && stringFlags.has(key);
}
