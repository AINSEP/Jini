/**
 * R3: packages/protocol/** must not import any OD DTO / prompts / analytics / design-systems /
 * anything under foundry/**, examples/**, or AI-Dev-Shop/**.
 * Enforces the downward-only edge @od/* -> @jini-ai/protocol. Shared run/event/error/storage/registry contracts
 * now live in the dependency-free core kernel; protocol re-exports their exact public subpaths
 * for published compatibility. No other `@jini-ai/*` imports are allowed, so a wire contract
 * cannot start depending on kernel services or a feature runtime.
 * Kept separate from the engine-boundary check (as OD splits its guards) even though it shares
 * the same forbidden-directory list as `check-engine-boundaries.ts`'s R1, because protocol's
 * shared-contract-only rule is stricter than and distinct from R1/R2.
 */
import { dirname, join, relative, resolve } from 'node:path';
import type { Violation } from './check-engine-boundaries.js';
import { extractImports, listSourceFiles, REPO_ROOT } from './lib/walk-imports.js';

const FORBIDDEN_TOP_LEVEL_DIRS = ['foundry', 'examples', 'AI-Dev-Shop'];
// Exact leaves preserve protocol compatibility without opening the kernel root or its services.
const SHARED_CORE_CONTRACTS = new Set([
  '@jini-ai/core/contracts/run',
  '@jini-ai/core/contracts/run-events',
  '@jini-ai/core/contracts/api-errors',
  '@jini-ai/core/contracts/event-log',
  '@jini-ai/core/contracts/journal',
  '@jini-ai/core/contracts/registry',
]);

export interface CheckProtocolPurityOptions {
  /** Treat this directory as the repo root for both scanning and path classification. */
  readonly repoRoot?: string;
  /** Treat this directory as protocol's src root. Defaults to `<repoRoot>/packages/protocol/src`. */
  readonly protocolSrc?: string;
}

function checkProtocolImports({ root, absFile, file, violations }: { root: string; absFile: string; file: string; violations: Violation[] }): void {
  for (const ref of extractImports({ absFilePath: absFile })) {
    const spec = ref.specifier;

    if (spec.startsWith('@jini-ai/')) {
      if (SHARED_CORE_CONTRACTS.has(spec)) continue;
      violations.push({
        rule: 'R3-protocol-purity',
        file,
        reason: `imports "${spec}" — @jini-ai/protocol may depend only on its shared core contracts`,
      });
      continue;
    }

    if (spec.startsWith('.')) {
      const resolvedAbs = resolve(dirname(absFile), spec);
      const resolvedRel = relative(root, resolvedAbs).split('\\').join('/');
      const topSegment = resolvedRel.split('/')[0] ?? '';
      if (FORBIDDEN_TOP_LEVEL_DIRS.includes(topSegment)) {
        violations.push({
          rule: 'R3-protocol-purity',
          file,
          reason: `relative import "${spec}" resolves into ${topSegment}/ — protocol must not depend on OD/product code`,
        });
      }
    }
  }
}

/** @param options Overrides for self-testing against fixtures — see `checkEngineBoundaries`'s doc. */
export async function checkProtocolPurity(
  options: CheckProtocolPurityOptions = {},
): Promise<Violation[]> {
  const root = options.repoRoot ?? REPO_ROOT;
  const violations: Violation[] = [];
  const protocolSrc = options.protocolSrc ?? join(root, 'packages', 'protocol', 'src');
  const files = listSourceFiles({ dir: protocolSrc });

  for (const absFile of files) {
    const file = relative(root, absFile).split('\\').join('/');

    checkProtocolImports({ root, absFile, file, violations });
  }

  return violations;
}
