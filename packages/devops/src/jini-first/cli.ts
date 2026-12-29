#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { check } from './check.js';
import { checkAll } from './check-all.js';
import type { Finding } from './findings.js';
import { hook } from './hook.js';
import type { LabelEvent } from './review-policy.js';
import { createCapabilityMatcher, loadCapabilities, type CapabilityMatcher } from './index.js';

const USAGE = 'Usage: jini-first check [--base <ref>] [--label-events <file>] [--bootstrap-owner-id <id>] [--json] | check --all [--json] | hook [--warn] | search "<words>"';

/** This command's stdout and stderr are its output, read by CI and editor hooks. */
function print(line: string): void {
  process.stdout.write(`${line}\n`);
}

function reportFindings(findings: Finding[], json: boolean | undefined): number {
  if (json) print(JSON.stringify(findings));
  // A finding is this checker's own report row, not a caught error.
  else for (const finding of findings) {
    // log-safety-reviewed error-text: The command prints its own generated finding.
    process.stderr.write(`${finding.message}\n`);
  }
  return Number(findings.length > 0);
}

interface CheckOptions {
  all?: boolean | undefined;
  base?: string | undefined;
  json?: boolean | undefined;
  'label-events'?: string | undefined;
  'bootstrap-owner-id'?: string | undefined;
}

function parseBootstrapOwnerId(value: string | undefined): number | undefined {
  if (value === undefined) return;
  const id = Number(value);
  // A bootstrap approver must be a positive numeric GitHub account ID.
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(id)) {
    throw new Error('--bootstrap-owner-id expects a positive numeric GitHub account ID');
  }
  return id;
}

function reportCheck(base: string, options: CheckOptions, matcher: CapabilityMatcher): number {
  const eventFile = options['label-events'];
  const events: LabelEvent[] = eventFile ? JSON.parse(readFileSync(eventFile, 'utf8')) as LabelEvent[] : [];
  return reportFindings(check(process.cwd(), base, matcher, events, parseBootstrapOwnerId(options['bootstrap-owner-id'])), options.json);
}

function reportAll(matcher: CapabilityMatcher, json: boolean | undefined, conflicting: boolean): number {
  if (conflicting) throw new Error('check --all scans the whole tree and takes no base ref, label events or bootstrap owner. Run it without them, or drop --all.');
  return reportFindings(checkAll(process.cwd(), matcher), json);
}

function runCheck(values: CheckOptions, ref: string | undefined, matcher: CapabilityMatcher): number {
  const base = values.base ?? ref;
  if (values.all) return reportAll(matcher, values.json, Boolean(base ?? values['label-events'] ?? values['bootstrap-owner-id']));
  return reportCheck(base ?? 'origin/main', values, matcher);
}

function reportHook(matcher: CapabilityMatcher, warn = false): number {
  const findings = hook(JSON.parse(readFileSync(0, 'utf8')), process.cwd(), matcher);
  if (!findings.length) return 0;
  const message = findings.map(finding => finding.message).join('\n');
  // Claude adds advisory context before the tool runs without changing permissions.
  const decision = warn ? { additionalContext: message }
    : { permissionDecision: 'deny', permissionDecisionReason: message };
  print(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...decision } }));
  return 0;
}

function main(): number {
  const { positionals, values } = parseArgs({
    allowPositionals: true, options: { all: { type: 'boolean' }, base: { type: 'string' }, 'label-events': { type: 'string' }, 'bootstrap-owner-id': { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' }, warn: { type: 'boolean' } },
  });
  const [command, ...args] = positionals;
  if (values.help) {
    print(USAGE);
    return 0;
  }
  const matcher = createCapabilityMatcher(loadCapabilities());
  switch (command) {
    case 'check':
      return runCheck(values, args[0], matcher);
    case 'search': {
      for (const result of matcher.search(args.join(' '))) {
        print(`${result.entryPoint} — ${result.capability}\n  ${result.importLine}`);
      }
      return 0;
    }
    case 'hook':
      return reportHook(matcher, values.warn);
    default:
      throw new Error(USAGE);
  }
}

try {
  process.exitCode = main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (process.argv.includes('--json')) print(JSON.stringify([{ rule: 'error', message }]));
  else process.stderr.write(`jini-first: ${message}\n`);
  process.exitCode = 1;
}
