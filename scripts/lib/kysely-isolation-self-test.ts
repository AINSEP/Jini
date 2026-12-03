import { diffKyselyDebt, inspectKyselyImports } from '../check-kysely-isolation.js';

export function runKyselyIsolationSelfTest(_required = {}, _optional = {}): string[] {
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
  return failures;
}
