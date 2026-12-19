/** Platform and provider implementations of an existing package belong in opt-in subpaths. */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Violation } from './check-engine-boundaries.js';

const variantSuffix = /^(.+)-(android|ios|macos|windows|linux|whisper|web|electron|node)$/;

export function checkPackageVariants({ repoRoot }: { repoRoot: string }): Violation[] {
  const packagesDir = join(repoRoot, 'packages');
  const packages = readdirSync(packagesDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(packagesDir, entry.name, 'package.json')))
    .map(entry => entry.name);
  const packageNames = new Set(packages);
  const violations: Violation[] = [];

  for (const name of packages) {
    const match = variantSuffix.exec(name);
    // A suffix alone says nothing about domain ownership. Require the base package to exist.
    if (!match || !packageNames.has(match[1]!)) continue;
    const [, base, variant] = match;
    violations.push({
      rule: 'R18-package-variant',
      file: `packages/${name}/package.json`,
      reason: `Publish this variant from packages/${base} as the optional ./${variant} subpath.`,
    });
  }

  return violations;
}
