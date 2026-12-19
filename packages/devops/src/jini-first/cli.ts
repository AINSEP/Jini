#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { check } from './check.js';
import { hook } from './hook.js';
import { createCapabilityMatcher, loadCapabilities, type CapabilityMatcher } from './index.js';

const USAGE = 'Usage: jini-first check [--base <ref>] [--json] | hook | search "<words>"';

function reportCheck(base: string, json: boolean | undefined, matcher: CapabilityMatcher): number {
  const findings = check(process.cwd(), base, matcher);
  if (json) console.log(JSON.stringify(findings));
  else for (const finding of findings) console.error(finding.message);
  return Number(findings.length > 0);
}

function reportHook(matcher: CapabilityMatcher): number {
  const findings = hook(JSON.parse(readFileSync(0, 'utf8')), process.cwd(), matcher);
  // Claude Code's PreToolUse permission decision goes to stdout with exit 0.
  if (findings.length) console.log(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PreToolUse', permissionDecision: 'deny',
    permissionDecisionReason: findings.map(finding => finding.message).join('\n'),
  } }));
  return 0;
}

function main(): number {
  const { positionals, values } = parseArgs({
    allowPositionals: true, options: { base: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' } },
  });
  const [command, ...args] = positionals;
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const matcher = createCapabilityMatcher(loadCapabilities());
  switch (command) {
    case 'check':
      return reportCheck(values.base ?? args[0] ?? 'origin/main', values.json, matcher);
    case 'search': {
      for (const result of matcher.search(args.join(' '))) {
        console.log(`${result.entryPoint} — ${result.capability}\n  ${result.importLine}`);
      }
      return 0;
    }
    case 'hook':
      return reportHook(matcher);
    default:
      throw new Error(USAGE);
  }
}

try {
  process.exitCode = main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (process.argv.includes('--json')) console.log(JSON.stringify([{ rule: 'error', message }]));
  else console.error(`jini-first: ${message}`);
  process.exitCode = 1;
}
