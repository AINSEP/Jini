import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { runHostChecks, type HostProfile } from './index.js'

const workspaces: string[] = []
afterEach(() => {
  for (const root of workspaces.splice(0)) rmSync(root, { recursive: true, force: true })
})

function repository() {
  const root = mkdtempSync(join(tmpdir(), 'host-checks-'))
  workspaces.push(root)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('init', '-q')
  git('config', 'user.name', 'Fixture')
  git('config', 'user.email', 'fixture@example.invalid')
  function write(path: string, text: string) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  function commit(message: string) {
    git('add', '.')
    git('commit', '-qm', message)
    return git('rev-parse', 'HEAD')
  }
  return { root, write, commit }
}

const complexity: HostProfile = {
  version: 1, roots: ['src'], include: ['src/**/*.ts'], exclude: [], corpusExclude: [],
  complexity: { debt: 'complexity.json', cyclomatic: 1, cognitive: 10 },
}
const comment = 'Keep the writer alive until the transaction finishes'
const why: HostProfile = {
  version: 1, roots: ['src'], include: ['src/**/*.ts'], exclude: [], corpusExclude: ['reports/**'],
  whyComments: { debt: 'why.json', additionalRoots: [] },
}

it('runs two hosts with different exclusions and limits against the same immutable head', async () => {
  const { root, write, commit } = repository()
  write('src/quiet.ts', 'export const value = 1')
  write('src/other.ts', 'export const value = 2')
  write('complexity.json', '[]')
  const base = commit('base')
  write('src/noisy.ts', 'export function run(a: boolean) { if (a) return 1; return 2 }')
  write('src/other.ts', 'export function other(a: boolean, b: boolean) { if (a) return 1; if (b) return 2; return 3 }')
  const head = commit('head')
  write('src/noisy.ts', 'unclean = }')
  const input = { root, base, head, profile: complexity }
  const result = await runHostChecks(input)
  expect(result).toEqual({
    version: 1, exit: 1, base, head, findings: [
      { check: 'complexity', path: 'src/noisy.ts', line: 1, id: '["src/noisy.ts","run","complexity"]', reason: 'new' },
      { check: 'complexity', path: 'src/other.ts', line: 1, id: '["src/other.ts","other","complexity"]', reason: 'new' },
    ],
  })
  expect(await runHostChecks(input)).toEqual(result)
  expect(await runHostChecks({
    ...input,
    profile: { ...complexity, exclude: ['src/other.ts'], complexity: { ...complexity.complexity!, cyclomatic: 2 } },
  })).toEqual({ version: 1, exit: 0, base, head, findings: [] })
})

it('ignores quoted comments in excluded reports and applies deterministic finding order', async () => {
  const { root, write, commit } = repository()
  const other = 'Retain the previous version while the swap is pending'
  write('src/z.ts', '// ' + comment + '\nexport const value = 1\n')
  write('src/a.ts', '// ' + other + '\nexport const value = 2\n')
  write('why.json', '{"version":1,"allow":[]}')
  const base = commit('base')
  write('src/z.ts', 'export const value = 1\n')
  write('src/a.ts', 'export const value = 2\n')
  write('reports/quoted.md', comment + '\n' + other)
  write('reports/quoted.ts', '// ' + comment)
  const head = commit('head')
  const input = { root, base, head, profile: why }
  const result = await runHostChecks(input)
  expect(result).toMatchObject({
    exit: 1, findings: [
      { check: 'why-comments', path: 'src/a.ts', line: 1, reason: 'removed' },
      { check: 'why-comments', path: 'src/z.ts', line: 1, reason: 'removed' },
    ],
  })
  expect(await runHostChecks({ ...input, profile: { ...why, include: ['src/z.ts', 'src/a.ts'] } })).toEqual(result)
  expect(await runHostChecks({ ...input, profile: { ...why, corpusExclude: [] } })).toEqual({
    version: 1, exit: 0, base, head, findings: [],
  })
})

it('rejects missing commits, empty selections, escaping paths and symlinked sources', async () => {
  const { root, write, commit } = repository()
  write('src/live.ts', 'export const value = 1')
  write('complexity.json', '[]')
  const base = commit('base')
  symlinkSync('../outside', join(root, 'src/link.ts'))
  const head = commit('symlink')
  const input = { root, base, head: base, profile: complexity }
  const source = { version: 1, exit: 2, error: 'source' }
  expect(await runHostChecks({ ...input, head: 'f'.repeat(40) })).toEqual(source)
  expect(await runHostChecks({ ...input, head: 'HEAD' })).toEqual(source)
  expect(await runHostChecks({ ...input, head })).toEqual(source)
  expect(await runHostChecks({ ...input, profile: { ...complexity, include: ['src/absent.ts'] } })).toEqual(source)
  expect(await runHostChecks({ ...input, profile: { ...complexity, roots: ['../src'] } })).toEqual({
    version: 1, exit: 2, error: 'profile',
  })
  expect(await runHostChecks({ ...input, check: 'why-comments' })).toEqual({ version: 1, exit: 2, error: 'profile' })
})

it('discards all findings when the analyzer encounters invalid source', async () => {
  const { root, write, commit } = repository()
  write('src/a.ts', 'export function run(a: boolean) { if (a) return 1; return 2 }')
  write('complexity.json', '[]')
  const base = commit('base')
  write('src/z.ts', 'let broken = }')
  const head = commit('broken')
  expect(await runHostChecks({ root, base, head, profile: complexity })).toEqual({
    version: 1, exit: 2, error: 'analyzer',
  })
})

it('validates both baselines before evaluating results', async () => {
  const { root, write, commit } = repository()
  write('src/a.ts', 'export const value = 1')
  const base = commit('base without debt')
  write('complexity.json', '[]')
  const head = commit('head with debt')
  expect(await runHostChecks({ root, base, head, profile: complexity })).toEqual({
    version: 1, exit: 2, error: 'source',
  })
})

function runCli(...args: string[]) {
  const bin = new URL('../bin/host-checks.ts', import.meta.url).pathname
  return spawnSync(process.execPath, ['--import', 'tsx', bin, ...args], { encoding: 'utf8' })
}

it('emits exactly one JSON result on stdout for a clean CLI check', () => {
  const { root, write, commit } = repository()
  write('src/a.ts', 'export const value = 1')
  write('why.json', '{"version":1,"allow":[]}')
  const base = commit('base')
  write('profile.json', JSON.stringify(why))
  const clean = runCli('--root', root, '--profile', join(root, 'profile.json'), '--base', base, '--head', base, '--format', 'json')
  expect([clean.status, clean.stdout, clean.stderr]).toEqual([
    0, JSON.stringify({ version: 1, exit: 0, base, head: base, findings: [] }) + '\n', '',
  ])
})

it('keeps CLI usage diagnostics on stderr in JSON mode', () => {
  const invalid = runCli('--format', 'json', '--check', 'unknown')
  expect([invalid.status, invalid.stdout, invalid.stderr]).toEqual([
    2, '{"version":1,"exit":2,"error":"usage"}\n', 'host checks: usage\n',
  ])
})

it('reports a complexity finding with its fixed code in text mode', () => {
  const { root, write, commit } = repository()
  write('src/a.ts', 'export const value = 1')
  write('complexity.json', '[]')
  const base = commit('base')
  write('src/a.ts', 'export function run(a: boolean) { if (a) return 1; return 2 }')
  const head = commit('head')
  write('profile.json', JSON.stringify(complexity))
  const finding = runCli('--root', root, '--profile', join(root, 'profile.json'), '--base', base, '--head', head)
  expect([finding.status, finding.stdout, finding.stderr]).toEqual([
    1, '[complexity] src/a.ts:1 new ["src/a.ts","run","complexity"]\n', '',
  ])
})
