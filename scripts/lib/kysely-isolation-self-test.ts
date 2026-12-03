import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkKyselyIsolation, diffKyselyDebt, inspectKyselyImports } from '../check-kysely-isolation.js';

function checkDebtAndRoots(failures: string[]): void {
  const repoRoot = mkdtempSync(join(tmpdir(), 'jini-kysely-isolation-'));
  const file = 'packages/example/src/domain.cjs';
  const debt = 'scripts/kysely-isolation-debt.json';
  const workspaceFile = 'extensions/nested/example/src/domain.mjs';
  const put = (path: string, source: string): void => {
    mkdirSync(dirname(join(repoRoot, path)), { recursive: true });
    writeFileSync(join(repoRoot, path), source);
  };
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: repoRoot, stdio: 'pipe' });
  };
  const commit = (): void => {
    git('add', '.');
    git('-c', 'user.name=Guard Self-Test', '-c', 'user.email=guard@example.invalid',
      '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'Fixture');
  };
  const existing = "const db = require('kysely');";
  const raised = existing + "\nconst other = require('kysely/helpers/postgres');";
  try {
    git('init', '--quiet');
    put('pnpm-workspace.yaml', 'packages:\n  - packages/*\n  - extensions/nested/example\n');
    put('packages/example/package.json', '{"name":"@jini-ai/example"}');
    put('extensions/nested/example/package.json', '{"name":"@jini-ai/nested-example"}');
    put(file, existing);
    commit();
    put(debt, JSON.stringify({ [file]: 1 }));
    if (checkKyselyIsolation({ repoRoot }).length) failures.push('R16 must admit existing imports when first adopting the debt file');
    put(file, raised);
    put(debt, JSON.stringify({ [file]: 2 }));
    if (!checkKyselyIsolation({ repoRoot }).some(violation => violation.file === file)) failures.push('R16 must reject initial debt above the imports at the base');
    put(file, existing);
    put(debt, JSON.stringify({ [file]: 1 }));
    commit();
    put(file, raised);
    put(debt, JSON.stringify({ [file]: 2 }));
    commit();
    const againstBase = (): ReturnType<typeof checkKyselyIsolation> => checkKyselyIsolation({ repoRoot }, { baseRef: 'HEAD^' });
    if (!againstBase().some(violation => violation.file === file)) failures.push('R16 must reject imports hidden by a raised allowance on the branch');
    put(file, 'const db = null;');
    put(debt, '{}');
    if (againstBase().length) failures.push('R16 must allow removal of debt once the imports are gone');
    put(workspaceFile, existing);
    if (!againstBase().some(violation => violation.file === workspaceFile)) failures.push('R16 must scan nested workspace packages outside the original source roots');
    put(debt, JSON.stringify({ [workspaceFile]: 1 }));
    if (!againstBase().some(violation => violation.file === workspaceFile)) failures.push('R16 must reject moving an allowance to another file');
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

export function runKyselyIsolationSelfTest(): string[] {
  const domain = 'packages/example/src/domain.ts';
  const bad = [
    "import type { Kysely } from 'kysely';",
    "type Sql = import('kysely').RawBuilder<unknown>;",
    "export { sql } from 'kysely';",
    "const deferred = import('kysely/helpers/postgres');",
    "import kysely = require('kysely');",
    "const common = require('kysely');",
  ].join('\n');
  const hits = inspectKyselyImports({ file: domain, source: bad });
  const failures: string[] = [];
  if (hits.join(',') !== '1,2,3,4,5,6') failures.push('R16 must flag type, static, re-export, dynamic and CommonJS imports');
  for (const file of ['packages/example/src/sql/repo.ts', 'packages/db/src/kernel.ts',
    'packages/example/src/__tests__/helper.ts', 'examples/demo/repo.test.ts', 'packages/chat/src/store/runtime/kernel.ts']) {
    if (inspectKyselyImports({ file, source: bad }).length) failures.push(`R16 must allow ${file}`);
  }
  const good = "// import { sql } from 'kysely';\nconst peer = 'kysely';";
  if (inspectKyselyImports({ file: domain, source: good }).length) failures.push('R16 must ignore module names in comments and data');
  const js = { file: 'packages/example/src/domain.js', source: "/** @import { Kysely } from 'kysely' */\nconst db = null;" };
  if (inspectKyselyImports(js).length !== 1) failures.push('R16 must flag JavaScript JSDoc imports');
  const current = new Map([[domain, hits]]);
  if (diffKyselyDebt({ current, debt: { [domain]: 6 } }).length) failures.push('R16 must accept exact existing debt');
  if (diffKyselyDebt({ current, debt: { [domain]: 5 } }).length !== 1) failures.push('R16 must reject debt growth');
  if (diffKyselyDebt({ current, debt: { [domain]: 7 } }).length !== 1) failures.push('R16 must reject stale debt');
  const commonJs = [
    'const db = require("kysely");',
    'const other = module.require("kysely/helpers/postgres");',
    'const bracket = module["require"]("kysely");',
    'const unrelated = container.require("kysely");',
    'const computed = module.require(packageName);',
  ].join('\n');
  if (inspectKyselyImports({ file: 'packages/example/src/domain.cjs', source: commonJs }).join(',') !== '1,2,3') {
    failures.push('R16 must flag literal require and module.require in CommonJS source');
  }
  checkDebtAndRoots(failures);
  return failures;
}
