/** Which variable names count as credentials, and which of those can never be forwarded. */
export interface ProviderEnvPolicy {
  /** A name matching any pattern (compared upper-cased) is a credential: held out of children unless opted in. */
  readonly patterns: readonly RegExp[];
  /** Credential names that can never be opted in: engine, loader and proxy variables, plus the host's own. */
  readonly deniedPrefixes: readonly string[];
  readonly deniedNames: readonly string[];
  readonly deniedSuffixes: readonly string[];
  /** The most names one CLI may receive. */
  readonly maxNamesPerAgent: number;
}

/** Default credential shapes: names ending in `_API_KEY`, `_TOKEN` or `_SECRET`. Hosts can add more. */
export const DEFAULT_PROVIDER_ENV_PATTERNS: readonly RegExp[] = Object.freeze([/_API_KEY$/, /_TOKEN$/, /_SECRET$/]);
/** The engine's own namespace and loader variables are never forwarded, whatever the host adds. */
export const DEFAULT_PROVIDER_ENV_DENIED_PREFIXES: readonly string[] = Object.freeze(['JINI_', 'NODE_', 'LD_', 'DYLD_']);
export const DEFAULT_PROVIDER_ENV_DENIED_SUFFIXES: readonly string[] = Object.freeze(['_PROXY']);
export const DEFAULT_PROVIDER_ENV_MAX_NAMES = 16;
/** Longest forwardable value; anything longer is treated as unset. */
export const PROVIDER_ENV_MAX_VALUE_LENGTH = 4096;
export const MAX_NAME_LENGTH = 128;
export const NAME_SHAPE = /^[A-Z][A-Z0-9_]*$/;
export const AGENT_ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Build a policy: the default patterns plus the host's, and the default deny lists plus the host's.
 * `replaceDefaultPatterns` drops the default patterns so the host's list is the whole definition.
 * @throws TypeError for a pattern with the `g` or `y` flag (stateful `test` would skip names).
 * @throws RangeError when `maxNamesPerAgent` is not a positive integer.
 * @example createProviderEnvPolicy({ patterns: [/_KEY$/], deniedPrefixes: ['ACME_'] })
 */
export function createProviderEnvPolicy(optional: {
  patterns?: readonly RegExp[]; replaceDefaultPatterns?: boolean;
  deniedPrefixes?: readonly string[]; deniedNames?: readonly string[]; deniedSuffixes?: readonly string[];
  maxNamesPerAgent?: number;
} = {}): ProviderEnvPolicy {
  const extra = optional.patterns ?? [];
  assertStatelessPatterns({ patterns: extra });
  const maxNamesPerAgent = positiveMaxNames({ value: optional.maxNamesPerAgent ?? DEFAULT_PROVIDER_ENV_MAX_NAMES });
  return Object.freeze({
    patterns: frozenUnion({ base: optional.replaceDefaultPatterns ? [] : DEFAULT_PROVIDER_ENV_PATTERNS, extra }),
    deniedPrefixes: frozenUnion({ base: DEFAULT_PROVIDER_ENV_DENIED_PREFIXES, extra: optional.deniedPrefixes }),
    deniedNames: frozenUnion({ base: [], extra: optional.deniedNames }),
    deniedSuffixes: frozenUnion({ base: DEFAULT_PROVIDER_ENV_DENIED_SUFFIXES, extra: optional.deniedSuffixes }),
    maxNamesPerAgent,
  });
}

function assertStatelessPatterns({ patterns }: { patterns: readonly RegExp[] }): void {
  for (const pattern of patterns) {
    if (pattern.global || pattern.sticky) {
      throw new TypeError(`Provider env pattern ${String(pattern)} must not use the g or y flag: RegExp.test would then skip matching names`);
    }
  }
}

function positiveMaxNames({ value }: { value: number }): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`Provider env maxNamesPerAgent must be a positive integer, got ${String(value)}`);
  }
  return value;
}

function frozenUnion<T>({ base, extra }: { base: readonly T[]; extra: readonly T[] | undefined }): readonly T[] {
  return Object.freeze([...base, ...(extra ?? [])]);
}

export const defaultPolicy = createProviderEnvPolicy();

/** True when the name is credential-shaped under the policy, compared upper-cased so `example_token` is caught too.
 * Every such name is removed from a CLI child's environment unless that CLI opted it in.
 */
export function isCredentialEnvName({ name }: { name: string }, { policy = defaultPolicy }: { policy?: ProviderEnvPolicy } = {}): boolean {
  const upper = name.toUpperCase();
  return policy.patterns.some(pattern => pattern.test(upper));
}

/** True only for an upper-case, credential-shaped name of at most 128 characters outside every deny list:
 * the names that may be held privately and opted in for a CLI.
 * @example isProviderEnvNameAllowed({ name: 'EXAMPLE_API_KEY' }) // true; NODE_AUTH_TOKEN and HTTP_PROXY are false
 */
export function isProviderEnvNameAllowed({ name }: { name: string }, { policy = defaultPolicy }: { policy?: ProviderEnvPolicy } = {}): boolean {
  if (name.length > MAX_NAME_LENGTH || !NAME_SHAPE.test(name)) return false;
  return isCredentialEnvName({ name }, { policy })
    && !policy.deniedNames.includes(name)
    && !policy.deniedPrefixes.some(prefix => name.startsWith(prefix))
    && !policy.deniedSuffixes.some(suffix => name.endsWith(suffix));
}

/** A forwardable value, or `undefined` when it is not a string, blank, over 4096 characters, or contains NUL/CR/LF. */
export function providerEnvValue({ value }: { value: unknown }): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  return value.length <= PROVIDER_ENV_MAX_VALUE_LENGTH && !/[\0\r\n]/.test(value)
    ? value : undefined;
}
