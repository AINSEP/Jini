#!/usr/bin/env node
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = 'Usage: jini-check-app-map <host-module.mjs> [--strict]';
const args = process.argv.slice(2);

async function readReport(path: string): Promise<Readonly<Record<string, readonly string[]>>> {
  const { default: check } = await import(pathToFileURL(resolve(path)).href) as {
    default?: () => Readonly<Record<string, readonly string[]>> | Promise<Readonly<Record<string, readonly string[]>>>;
  };
  // The host owns registry construction and calls the universal checker with its live adapters.
  if (typeof check !== 'function') throw new Error(`Host module "${path}" must default-export a function returning checkAppMap(...).`);
  return check();
}

async function run(): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { strict: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  // Load the host's actual adapters so the CI check observes the same registries as the guide.
  if (positionals.length !== 1) throw new Error(`Expected one host module. ${USAGE}`);
  const report = await readReport(positionals[0]!);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  // Hosts choose whether drift blocks their own CI.
  if (values.strict && Object.values(report).some(names => names.length > 0)) process.exitCode = 1;
}

await run().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`app_map_check_failed: ${message}\n`);
  // Keep the default mode advisory even if the host module fails to load.
  if (args.includes('--strict')) process.exitCode = 1;
});
