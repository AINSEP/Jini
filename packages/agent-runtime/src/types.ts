/**
 * @module types
 *
 * The central, product-neutral contract for this package: `RuntimeAgentDef`
 * declaratively describes how to detect, authenticate, and spawn a single
 * coding-agent CLI (Claude Code, Codex, Cursor, Aider, AMR, …). Everything
 * else in `@jini-ai/agent-runtime` — the registry, detection, launch, and
 * stream-parsing modules — operates on this type or on `DetectedAgent`, its
 * runtime-probed sibling.
 *
 * Ported from OD's `apps/daemon/src/runtimes/types.ts`. Product-neutral
 * as found — see `archived provenance ledger` for the full provenance table.
 */
import type { ExecFileOptions } from 'node:child_process';

export type DetectedAgent = import("@jini-ai/core/contracts/site/agent-runtime").DetectedAgent;

export type RuntimeExecOptions = ExecFileOptions & {
  env?: NodeJS.ProcessEnv;
};
