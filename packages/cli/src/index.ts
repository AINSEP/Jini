/**
 * @module @jini-ai/cli
 *
 * CLI transport-shell: HTTP-client-mode generic transport/infra ported from
 * OD's `apps/daemon/src/cli.ts` (extraction-plan §3 / §8 task 9). See
 * `archived provenance ledger` for the full classification of what was and wasn't
 * ported. This is a first generic slice, not the full `@jini-ai/cli` package.
 * This barrel itself registers nothing against `CommandRegistry` — see the
 * NOTE below for `main.ts`, this package's own bootable entrypoint, which does.
 */
export { parseFlags, positionalArgs, type FlagValue, type ParsedFlags, type ParseFlagsOptions, type PositionalArgsOptions, coerceCliValue, parsePortValue } from './flags.js';
export * from './request-fields.js';
export * from './daemon-url.js';
export * from './errors.js';
export * from './http.js';
export * from './prompt.js';
export * from './quiet-line.js';
export * from './stdin-line.js';
export * from './redact.js';
export * from './usage.js';
export * from './command-registry.js';
export * from './run-command.js';
export * from './daemon-command.js';
export * from './version-command.js';
export * from './local-daemon-discovery.js';
// NOTE: `main.ts` (the bootable `jini` binary, wired via `package.json`'s `"bin"` field) is
// deliberately NOT re-exported here. This barrel is imported as a plain library dependency;
// `main.ts` parses `process.argv` and may call `process.exit` as a side effect of being
// imported for real (guarded so that merely importing its named `main` export does not trigger
// that side effect — see `main.ts`'s own module doc) — bundling it into this barrel would mean
// `import '@jini-ai/cli'` could start behaving like a CLI invocation.

export { CommandRegistryToken } from "./tokens.js";
export { introspectProgram, toMcpTools } from "./introspection.js";
