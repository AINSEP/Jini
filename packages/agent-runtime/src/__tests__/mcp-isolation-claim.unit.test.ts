/** Security review C (2026-11-16): a per-run MCP isolation claim lets `planRun` skip the personal-MCP
 * consent. It is only true when the arguments the definition builds really isolate the run, so every
 * claim in the registry is checked here against built arguments, across the whole option matrix. */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { NativeToolPolicyInput } from '@jini-ai/core/contracts/agents';
import { planRun } from '../native-tool-policy.js';
import { AGENT_DEFS } from '../registry.js';
import { claudeArgsIsolateMcp } from '../defs/shared.js';

const ISOLATION_FLAG = '--strict-mcp-config';
const STAGED_CONFIG = '/tmp/run-1/.mcp.json';
/** The folder limit is validated against the real filesystem before any argument is built. */
const FOLDER = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-isolation-claim-')));
afterAll(() => rmSync(FOLDER, { recursive: true, force: true }));

interface Cell { userMcp: boolean | undefined; staged: boolean; parityBypass: boolean; folderLimit: boolean }

/** {capability true / false / unset} x {config staged / not} x {parity+bypass / not} x {folder limit / none}. */
const CELLS: readonly Cell[] = [true, false, undefined].flatMap(userMcp => [true, false].flatMap(staged =>
  [true, false].flatMap(parityBypass => [true, false].map(folderLimit => ({ userMcp, staged, parityBypass, folderLimit })))));

function policyFor({ userMcp, parityBypass }: Cell): NativeToolPolicyInput {
  return { nativeToolAccess: true, cliParity: parityBypass, permissionMode: parityBypass ? 'bypass' : 'restricted',
    nativeCapabilities: userMcp === undefined ? {} : { userMcp } };
}

function builtArgs(def: (typeof AGENT_DEFS)[number], cell: Cell): readonly string[] {
  const options = { ...policyFor(cell), ...(cell.folderLimit ? { filesystemRoot: FOLDER } : {}) };
  return def.buildArgs({ prompt: 'hello', imagePaths: [] }, { extraAllowedDirs: [], options, runtimeContext: cell.staged ? { mcpJsonPath: STAGED_CONFIG } : {} });
}

const perRunClaims = AGENT_DEFS.filter(def => typeof def.mcpIsolation === 'object');

describe('per-run MCP isolation claims', () => {
  it('the matrix has all 24 cells, including the unset capability', () => {
    expect(CELLS).toHaveLength(24);
    expect(CELLS.filter(cell => cell.userMcp === undefined)).toHaveLength(8);
  });

  it('a claim names the CLI version it was verified on: <name>@<cli version>@<date>', () => {
    for (const def of perRunClaims) {
      const stamp = typeof def.mcpIsolation === 'object' ? def.mcpIsolation.perRun : '';
      expect(stamp, def.id).toMatch(/^[a-z0-9-]+@\d+\.\d+\.\d+[0-9A-Za-z.+-]*@\d{4}-\d{2}-\d{2}$/);
    }
  });

  // CMS host stress run 2 (2026-12-10): with no claim, personal MCP OFF (the safe setting) could never run
  // Claude Code, although its argv already isolates. The claim is back on the shared predicate.
  it('the Claude definition claims per-run isolation: off runs isolated, unset asks first, on loads its own', () => {
    const claude = AGENT_DEFS.find(def => def.id === 'claude')!;
    expect(claude.mcpIsolation).toMatchObject({ perRun: 'claude-code@2.1.341@2026-12-10' });
    expect(perRunClaims.map(def => def.id)).toContain('claude');
    for (const cell of CELLS.filter(candidate => candidate.userMcp === false)) {
      expect(planRun({ def: claude, policy: policyFor(cell) }), JSON.stringify(cell)).toMatchObject({ verdict: 'RUN', loadsOwn: false });
      expect(builtArgs(claude, cell), JSON.stringify(cell)).toContain(ISOLATION_FLAG);
    }
    for (const cell of CELLS.filter(candidate => candidate.userMcp === undefined)) {
      expect(planRun({ def: claude, policy: policyFor(cell) }), JSON.stringify(cell)).toMatchObject({ verdict: 'ASK', keys: ['userMcp'] });
    }
    for (const cell of CELLS.filter(candidate => candidate.userMcp === true)) {
      expect(planRun({ def: claude, policy: policyFor(cell) }), JSON.stringify(cell)).toMatchObject({ verdict: 'RUN', loadsOwn: true });
    }
  });

  it('the Claude argument builder leaves the flag out in the cells a blanket claim would have covered', () => {
    const claude = AGENT_DEFS.find(def => def.id === 'claude')!;
    const withoutFlag = CELLS.filter(cell => cell.userMcp !== true && !builtArgs(claude, cell).includes(ISOLATION_FLAG));
    // owner decision 2026-11-30: unset MCP inherits without a folder isolation policy.

    expect(withoutFlag).toEqual([
      { userMcp: undefined, staged: true, parityBypass: true, folderLimit: false },
      { userMcp: undefined, staged: true, parityBypass: false, folderLimit: false },
      { userMcp: undefined, staged: false, parityBypass: true, folderLimit: false },
      { userMcp: undefined, staged: false, parityBypass: false, folderLimit: false },
    ]);
  });

  // Gemini Neon review 2026-12-10: the master switch off also counts as personal MCP off, so cover it.
  it('with the master switch off, every per-run claim runs isolated and its own verifier accepts the argv', () => {
    for (const def of perRunClaims) for (const userMcp of [true, false, undefined]) for (const staged of [true, false]) {
      const policy: NativeToolPolicyInput = { nativeToolAccess: false, nativeCapabilities: userMcp === undefined ? {} : { userMcp } };
      const plan = planRun({ def, policy });
      expect(plan, `${def.id} userMcp=${String(userMcp)}`).toMatchObject({ verdict: 'RUN', loadsOwn: false });
      const args = def.buildArgs({ prompt: 'hello', imagePaths: [] }, { extraAllowedDirs: [], options: policy, runtimeContext: staged ? { mcpJsonPath: STAGED_CONFIG } : {} });
      if (def.id === 'claude') expect(args).toContain(ISOLATION_FLAG);
      expect(typeof def.mcpIsolation === 'object' && def.mcpIsolation.isolatedArgs(args)).toBe(true);
    }
  });

  it('every per-run verifier accepts the built argv in each cell the plan runs isolated', () => {
    for (const def of perRunClaims) for (const cell of CELLS) {
      const plan = planRun({ def, policy: policyFor(cell) });
      if (plan.verdict !== 'RUN' || plan.loadsOwn) continue;
      expect(typeof def.mcpIsolation === 'object' && def.mcpIsolation.isolatedArgs(builtArgs(def, cell)), `${def.id} ${JSON.stringify(cell)}`).toBe(true);
    }
  });

  it('the Claude verifier needs the flag as a flag of its own', () => {
    expect(claudeArgsIsolateMcp(['-p', '--strict-mcp-config', '--mcp-config', STAGED_CONFIG])).toBe(true);
    expect(claudeArgsIsolateMcp(['-p', '--mcp-config', STAGED_CONFIG])).toBe(false);
    expect(claudeArgsIsolateMcp(['-p', '--append-system-prompt', '--strict-mcp-config'])).toBe(false);
    expect(claudeArgsIsolateMcp(['-p', '--', '--strict-mcp-config'])).toBe(false);
    expect(claudeArgsIsolateMcp([])).toBe(false);
  });
});

it.each([undefined, 'thread-1'])('builds exact Codex isolation overrides for create and resume (%s)', resumeSessionId => {
  const def = AGENT_DEFS.find(candidate => candidate.id === 'codex')!;
  const policy = { nativeToolAccess: false };
  const expected = ['-c', 'features.plugins=false', '-c', 'features.apps=false', '-c', 'features.skill_mcp_dependency_install=false'];
  const args = def.buildArgs({ prompt: 'hello', imagePaths: [], ...(resumeSessionId === undefined ? {} : { resumeSessionId }) },
    { extraAllowedDirs: [], options: policy, runtimeContext: {} });
  expect(planRun({ def, policy })).toMatchObject({ verdict: 'RUN', loadsOwn: false });
  expect(args.slice(args.indexOf(expected[1]!) - 1, args.indexOf(expected[1]!) + 5)).toEqual(expected);
  const claim = def.mcpIsolation;
  if (typeof claim !== 'object') throw new Error('Expected a Codex isolation claim');
  expect(claim.isolatedArgs(args)).toBe(true);
  expect(claim.isolatedArgs([...expected, '-c', 'features.apps=true'])).toBe(false);
  expect(claim.isolatedArgs(['--', ...expected])).toBe(false);
  expect(claim.isolatedArgs(expected.filter(arg => arg !== '-c'))).toBe(false);
});
