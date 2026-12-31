import { execFileSync } from 'node:child_process'
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  classifyBlock, compareDebt, debtAtBase, exactRenames, extractComments, findingBaseline, parseFindingBaseline, readFindingRows,
  resolveTrustedDebtBase, scanGitRationale, scanRationale, type FindingRow,
} from './index.js'
import { checkErrorRatchet, scanErrorSource, scanHookSource } from './ast.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function repository() {
  const root = mkdtempSync(join(tmpdir(), 'guard-fixture-'))
  roots.push(root)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('init', '-q')
  const put = (name: string, text: string) => writeFileSync(join(root, name), text)
  function commit() {
    git('add', '-A')
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture', '--no-gpg-sign')
    return git('rev-parse', 'HEAD')
  }
  return { root, put, git, commit }
}

const rationale = '// Preserve café accents from the original workspace label.\n'
const body = Array.from({ length: 15 }, (_, index) => `export const word${index} = ${index};\n`).join('')
const scanWhy = (root: string, baseRef: string, targetRef?: string) =>
  scanGitRationale({ root, baseRef, include: () => true, ...(targetRef && { targetRef }) })

describe('source-only rationale survival', () => {
  it('finds unstaged removals and accepts exact rewrapped comments in untracked source', () => {
    const repo = repository()
    repo.put('a.ts', rationale + body)
    const base = repo.commit()
    repo.put('a.ts', body)
    expect(classifyBlock(rationale)).toEqual({ normalized: 'preserve café accents from the original workspace label.', id: '49ae7a6171c3' })
    expect(scanWhy(repo.root, base)).toEqual([{
      rule: 'why/lost-rationale', file: 'a.ts', key: '49ae7a6171c3',
      line: 1, related: [], value: 1, message: 'Preserve this rationale in maintained source: preserve café accents from the original workspace label.',
    }])
    expect(scanWhy(repo.root, base, 'HEAD')).toEqual([])
    repo.put('note.md', rationale)
    repo.put('b.ts', 'const text = "Preserve café accents from the original workspace label.";')
    expect(scanWhy(repo.root, base)).toHaveLength(1)
    repo.put('b.ts', '// Preserve café accents from\n// the original workspace label.\n')
    expect(scanWhy(repo.root, base)).toEqual([])
  })

  it('keeps the direct source scanner limited to maintained code', () => {
    const changedBase = [{ path: 'worker.ts', text: rationale }]
    const current = [{ path: 'notes.md', text: rationale }]
    expect(scanRationale({ changedBase, current }).map(row => row.key)).toEqual(['49ae7a6171c3'])
  })

  it('exempts committed whole-file deletions and reports rationale lost in a rename', () => {
    const repo = repository()
    repo.put('gone.ts', rationale + body)
    const base = repo.commit()
    rmSync(join(repo.root, 'gone.ts'))
    const deleted = repo.commit()
    expect(scanWhy(repo.root, base, deleted)).toEqual([])
    repo.put('kept.ts', rationale + body)
    const old = repo.commit()
    rmSync(join(repo.root, 'kept.ts'))
    repo.put('renamed.ts', body)
    const renamed = repo.commit()
    expect(scanWhy(repo.root, old, renamed).map(({ file, line }) => [file, line])).toEqual([['kept.ts', 1]])
  })

  it('ignores comments inside string and regex literals and distinguishes edited wording', () => {
    expect(extractComments('const uri = "https://host"; const re = /\\/\\//;\n' + rationale).map(block => block.text)).toEqual([rationale.trimEnd()])
    const repo = repository()
    repo.put('a.ts', rationale + body)
    const base = repo.commit()
    repo.put('a.ts', rationale.replace('original', 'new') + body)
    expect(scanWhy(repo.root, base)).toHaveLength(1)
  })
})

describe('hook injection', () => {
  it('reports direct custom hooks with IDs stable across line shifts', () => {
    const source = 'function Widget() { const result = useData(); return <div>{result}</div>; }'
    const rows = scanHookSource('widget.tsx', source)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ file: 'widget.tsx', rule: 'hooks/not-injected', line: 1 })
    expect(rows[0]!.key).toBe(JSON.stringify(['Widget', 'useData', 'eca66198378d6e43768c']))
    expect(scanHookSource('widget.tsx', '\n\n' + source)).toEqual([{ ...rows[0], line: 3 }])
  })

  it('resolves alias chains, React imports, shadowed props and nested component scopes', () => {
    const text = `
      import React, { useState as useBuiltin } from 'react';
      const Widget = React.memo(React.forwardRef(function (props) {
        const group = props.hooks;
        const { useData } = group;
        const useAlias = useData;
        useData(); useAlias(); group.useData(); useBuiltin(); React.useEffect();
        { const group = external; group.useData(); }
        { const useBuiltin = external; useBuiltin(); }
        function Child() { useData(); return <div/>; }
        return <Child/>;
      }));
    `
    expect(scanHookSource('widget.tsx', text).map(row => JSON.parse(row.key).slice(0, 2))).toEqual([
      ['Widget', 'group.useData'], ['Widget', 'useBuiltin'], ['Child', 'useData'],
    ])
  })
})

describe('error copy', () => {
  it.each([
    ['try { work(); } catch (error) { return reporter.describe({ error }); }', []],
    ['try { work(); } catch { return null; }', ['catch-uses-error']],
    ['work().catch((error) => reporter.describe({ error }));', []],
    ['work().catch((error) => ({ error: "Something went wrong" }));', ['catch-reporter-copy', 'catch-uses-error', 'specific-copy']],
    ['try { work(); } catch (error) { throw new Error("Retry the export."); }', ['catch-reporter-copy', 'catch-uses-error']],
    ['try { work(); } catch (error) { setError(error.message); }', ['catch-reporter-copy']],
  ])('checks the handler and outward copy in %s', (source, rules) => {
    expect(scanErrorSource('worker.ts', source).map(row => row.rule).sort()).toEqual(rules.map(rule => 'errors/' + rule))
  })

  it('applies the host copy policy without changing finding keys across line shifts', () => {
    const source = 'work().catch(error => notify(render(error), "Try again"));'
    const policy = { isVagueCopy: (text: string) => text === 'Try again', isCopySink: (name: string) => name === 'notify', isTrustedCall: (name: string) => name === 'render' }
    const rows = scanErrorSource('worker.ts', source, policy)
    expect(rows.map(row => row.rule)).toEqual(['errors/catch-reporter-copy', 'errors/specific-copy'])
    expect(scanErrorSource('worker.ts', '\n' + source, policy)).toEqual(rows.map(row => ({ ...row, line: row.line! + 1 })))
    expect(scanErrorSource('worker.ts', source)).toEqual([])
  })

  it('uses historic adoption and preserves the tighter committed HEAD allowance', () => {
    const repo = repository()
    const old = 'try { work(); } catch { return null; }'
    repo.put('worker.ts', old)
    const adoption = repo.commit()
    const options = { root: repo.root, baselinePath: 'baseline.json', baseRef: adoption, adoptionRef: adoption,
      current: [{ path: 'worker.ts', text: old }], include: (file: string) => file.endsWith('.ts'), prepare: true }
    expect(scanErrorSource('worker.ts', old)[0]?.key).toBe('<module>:2c10f662a2c4fb833005')
    const prepared = checkErrorRatchet(options)
    expect(prepared.regressions).toEqual([])
    expect(prepared.raised).toEqual([])
    expect(prepared.baseline.findings).toEqual(readFindingRows(scanErrorSource('worker.ts', old)))
    repo.put('baseline.json', JSON.stringify({ source: adoption, findings: [] }))
    const head = repo.commit()
    const tightened = checkErrorRatchet(options)
    expect(tightened.regressions).toEqual([])
    expect(tightened.raised).toEqual(prepared.baseline.findings)
    const existing = checkErrorRatchet({ ...options, baseRef: head, prepare: false, proposed: JSON.stringify(prepared.baseline) })
    expect(existing.regressions).toEqual(scanErrorSource('worker.ts', old))
  })
})

describe('trusted debt and weighted findings', () => {
  it('reads committed JSON and derives missing debt from the same zero-base parent', () => {
    const repo = repository()
    repo.put('legacy.json', '{"count":1}')
    const original = repo.commit()
    repo.put('legacy.json', '{"count":2}')
    repo.put('debt.json', '{"count":3}')
    const first = repo.commit()
    repo.put('debt.json', '{"count":9}')
    const location = { root: repo.root, file: 'debt.json' }
    const parse = (text: string): number => JSON.parse(text).count
    expect(debtAtBase(location, { parse })).toBe(3)
    expect(resolveTrustedDebtBase(repo.root, '0'.repeat(40), first)).toBe(original)
    expect(debtAtBase(location, { baseRef: '0'.repeat(40), firstCommit: first,
      whenMissing: read => parse(read('legacy.json')!) })).toBe(1)
    expect(debtAtBase(location, { baseRef: original })).toBeNull()
    expect(() => debtAtBase(location, { baseRef: '--help' })).toThrow()
    expect(() => resolveTrustedDebtBase(repo.root, '0'.repeat(40))).toThrow('first commit')
  })

  it('round trips the legacy baseline and retains its size ledger', () => {
    const row = { rule: 'example', file: 'one.ts', related: ['two.ts'], key: 'stable', value: 2 }
    const baseline = findingBaseline('initial-commit', [row], { 'one.ts': 20 })
    expect(baseline).toEqual({ version: 1, source: 'initial-commit', findings: [row], sizes: { 'one.ts': 20 } })
    expect(parseFindingBaseline(JSON.stringify(baseline), 'initial-commit')).toEqual(baseline)
    expect(() => parseFindingBaseline(JSON.stringify(baseline), 'unknown')).toThrow('version or source')
    expect(() => parseFindingBaseline(JSON.stringify({ ...baseline, sizes: [] }), 'initial-commit')).toThrow('sizes')
  })

  it('transfers only exact renames, including related paths, and reports all four comparisons', () => {
    const repo = repository()
    repo.put('primary.ts', body)
    repo.put('relation.ts', body.replaceAll('word', 'relation'))
    repo.put('modified.ts', 'const old = 1;')
    const base = repo.commit()
    renameSync(join(repo.root, 'primary.ts'), join(repo.root, 'primary new.ts'))
    renameSync(join(repo.root, 'relation.ts'), join(repo.root, 'relation\nnew.ts'))
    rmSync(join(repo.root, 'modified.ts'))
    repo.put('modified new.ts', 'const newValue = 2;')
    repo.git('add', '-A')
    const renames = exactRenames(repo.root, base)
    expect(renames).toEqual(new Map([['primary.ts', 'primary new.ts'], ['relation.ts', 'relation\nnew.ts']]))
    const old: FindingRow = { rule: 'example', file: 'primary.ts', related: ['relation.ts'], key: 'stable', value: 2 }
    const moved = { ...old, file: 'primary new.ts', related: ['relation\nnew.ts'] }
    expect(compareDebt({ actual: [moved], proposed: [moved], trusted: [old], renames })).toEqual({
      regressions: [], raised: [], missing: [], stale: [],
    })
    const raised = { ...moved, value: 3 }
    const stale = { ...moved, key: 'fixed' }
    expect(compareDebt({ actual: [raised, moved], proposed: [raised, stale], trusted: [old], renames })).toEqual({
      regressions: [raised, moved], raised: [stale, raised], missing: [moved], stale: [stale],
    })
    expect(() => readFindingRows([{ ...old, value: 0 }])).toThrow('Invalid finding')
  })
})

it('does not trust a local function shadowing the reporter import', () => {
  const code = "import { describeFailure } from 'reports'; function f() { function describeFailure(e) { return String(e) } try {} catch(e) { setError(describeFailure(e)) } }"
  expect(scanErrorSource('worker.ts', code).map(row => row.rule)).toEqual(['errors/catch-reporter-copy'])
})

it('recognizes a trusted imported formatter through an alias', () => {
  const code = "import { describeFailure as format } from 'reports'; try {} catch(e) { setError(format(e)) }"
  expect(scanErrorSource('worker.ts', code)).toEqual([])
})

it('checks committed rewordings against actual replacement comments and reports stale pairs', async () => {
  const { reviewCommittedRationale } = await import('./index.js')
  const repo = repository()
  repo.put('a.ts', rationale + body)
  const baseRef = repo.commit()
  const replacement = '// Keep the original spelling in displayed labels.'
  const pair = { from: classifyBlock(rationale).id, to: classifyBlock(replacement).id }
  repo.put('a.ts', replacement + '\n' + body)
  repo.put('words.json', JSON.stringify([pair]))
  const options = { root: repo.root, baseRef, rewordingsPath: 'words.json', targetRef: repo.commit(), include: () => true }
  repo.put('a.ts', body)
  const result = reviewCommittedRationale(options)
  expect(result.removed).toEqual([{ file: 'a.ts', line: 1, ...classifyBlock(rationale) }])
  expect(result.missing).toEqual([])
  expect(result.stale).toEqual([])
  const changed = reviewCommittedRationale({ ...options, targetRef: repo.commit() })
  expect(changed.stale).toEqual([pair])
  expect(changed.missing).toEqual(result.removed)
})

it('runs Oxlint hook and host rules with keys independent of source locations', async () => {
  const { checkOxlintHooks } = await import('./ast.js')
  const code = "import { useState } from 'react'; function Widget({ visible }) { if (visible) useState(1); debugger; return null }"
  const scan = (file: string, text: string) => checkOxlintHooks({ sources: { [file]: text } }, { rules: { 'no-debugger': 'error' } })
  const first = await scan('widget.tsx', code)
  const moved = await scan('other.tsx', '\n\n' + code)
  expect(first.some(row => row.rule.includes('rules-of-hooks'))).toBe(true)
  expect(first.some(row => row.rule.includes('no-debugger'))).toBe(true)
  expect(moved.map(row => row.key)).toEqual(first.map(row => row.key))
})
