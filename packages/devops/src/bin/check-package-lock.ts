#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { verifyPackageLock, type PackageLockVerification } from '../checks/package-lock.js';

const usage = 'Usage: jini-check-package-lock <package-lock.json> --registry <URL> [--registry <URL>] [--required-package <name>]';
const reasons: Record<Extract<PackageLockVerification, { ok: false }>['reason'], string> = {
  'invalid-registry': 'Use HTTP(S) registry roots without credentials, query strings, fragments or ambiguous path segments.',
  'invalid-lockfile': 'Provide an npm lockfile v2 or v3 with a verifiable package tree.',
  'missing-package': 'The lockfile is missing a required direct package entry.',
  'unapproved-resolution': 'A lockfile entry does not resolve under an approved registry or a verified parent tarball.',
};

function cliInputs(args: string[]): { path: string; registries: string[]; requiredPackages: string[] } | null {
  const parsed = orFallbackSync({
    work: () => parseArgs({ args, allowPositionals: true, options: {
      registry: { type: 'string', multiple: true },
      'required-package': { type: 'string', multiple: true },
    } }),
    fallback: null,
    step: 'parse package lock check arguments',
  });
  if (!parsed) return null;
  const { positionals, values } = parsed;
  if (positionals.length !== 1 || !positionals[0] || !values.registry?.length) return null;
  return { path: positionals[0], registries: values.registry, requiredPackages: values['required-package'] ?? [] };
}

function run({ args, readText, writeError }: {
  args: string[]; readText: (path: string) => string; writeError: (text: string) => void;
}): number {
  const inputs = cliInputs(args);
  if (!inputs) { writeError(usage); return 2; }
  const lockfileText = orFallbackSync({ work: () => readText(inputs.path), fallback: undefined, step: 'read package lockfile' });
  if (lockfileText === undefined) { writeError('Could not read the package lockfile. Check its path and permissions.'); return 2; }
  const result = verifyPackageLock({ lockfileText, allowedRegistries: inputs.registries }, { requiredPackages: inputs.requiredPackages });
  // Lockfile URLs and command arguments can contain credentials. Only report fixed diagnostics.
  // The verifier adds only a sanitized locator for entry-specific rejections.
  if (!result.ok) {
    const location = result.entry ? ` at ${result.entry}` : '';
    writeError(`${result.reason}${location}. ${reasons[result.reason]}`);
    return 1;
  }
  return 0;
}

process.exitCode = run({ args: process.argv.slice(2), readText: (path) => readFileSync(path, 'utf8'),
  writeError: (text) => { process.stderr.write(`${text}\n`); } });
