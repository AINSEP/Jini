import { spawnSync } from 'node:child_process'
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { resolveTrustedDebtBase } from './debt-base.js'
import { compareDebt, exactRenames, type GuardFinding } from './finding-ratchet.js'
import { git } from './git.js'
import { fingerprint } from './guard-ast.js'
import { canonicalRoot, verifyRepository } from './source.js'

type Rule = 'error' | 'warn' | readonly ['error' | 'warn', ...unknown[]]
type Diagnostic = {
  filename: string; code: string; message: string
  labels?: { span?: { offset: number; length: number; line: number; column: number } }[]
}

function finding(root: string, paths: Set<string>, item: Diagnostic): GuardFinding {
  const file = item.filename.replace(/^\.\//u, '')
  if (!paths.has(file) || !item.code) throw new Error('Unexpected Oxlint diagnostic')
  const span = item.labels?.[0]?.span
  const source = readFileSync(join(root, file))
  const expression = span ? source.subarray(span.offset, span.offset + span.length).toString() : source.toString()
  return { rule: item.code, file, key: fingerprint(expression), message: item.message,
    related: [], value: 1, line: span?.line ?? 1, column: span?.column ?? 1 }
}

function lint(root: string, config: string, paths: string[]) {
  const executable = join(dirname(createRequire(import.meta.url).resolve('oxlint/package.json')), 'bin/oxlint')
  const result = spawnSync(process.execPath, [executable, '-c', config, '--disable-nested-config', '--no-ignore',
    '--format=json', '--threads=1', ...paths.map(file => './' + file)], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  if (result.status !== 0 && result.status !== 1) throw new Error('Oxlint did not finish', { cause: result.error })
  const { diagnostics, number_of_files } = JSON.parse(result.stdout) as { diagnostics: Diagnostic[]; number_of_files: number }
  if (number_of_files !== paths.length || (result.status && !diagnostics.length)) throw new Error('Incomplete Oxlint scan')
  const selected = new Set(paths)
  return diagnostics.map(item => finding(root, selected, item))
}

function scan(root: string, config: string, include: (path: string) => boolean) {
  const files = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  const paths = [...new Set(files.split('\0'))].filter(file => {
    if (!file || !include(file)) return false
    const path = join(root, file)
    return lstatSync(path, { throwIfNoEntry: false })?.isFile() && realpathSync(path) === path
  })
  const rows: GuardFinding[] = []
  for (let start = 0; start < paths.length; start += 100) rows.push(...lint(root, config, paths.slice(start, start + 100)))
  return rows
}

/** Run the same host rules on a detached trusted base and the current checkout.
 * Only reported locations use coordinates. Repeated findings count separately. */
export function checkOxlintWorktree({ root, baseRef, include, rules }: {
  root: string; baseRef: string; include: (path: string) => boolean; rules: Readonly<Record<string, Rule>>
}, { firstCommit, plugins = ['react'] }: { firstCommit?: string; plugins?: readonly string[] } = {}) {
  const directory = canonicalRoot(root)
  verifyRepository(directory)
  const base = resolveTrustedDebtBase(directory, baseRef, firstCommit)
  const temp = mkdtempSync(join(tmpdir(), 'lint-base-'))
  const checkout = join(temp, 'base')
  const config = join(temp, 'rules.json')
  try {
    writeFileSync(config, JSON.stringify({ plugins, rules }))
    git(directory, ['worktree', 'add', '--detach', checkout, base])
    try {
      const trusted = scan(checkout, config, include)
      const actual = scan(directory, config, include)
      const { regressions } = compareDebt({ trusted, actual, proposed: actual, renames: exactRenames(directory, base) })
      return { base, trusted, actual, regressions }
    } finally {
      git(directory, ['worktree', 'remove', checkout])
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
