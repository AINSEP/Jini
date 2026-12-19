import { describe, expect, it } from 'vitest'
import { compareComplexity, complexityScore, parseComplexityDebt, type Violation } from './complexity.js'

const limits = { debt: 'scripts/complexity-debt.json', cyclomatic: 10, cognitive: 10 }
const old: Violation = { file: 'src/main.ts', function: 'Host.run', line: 5, rule: 'complexity', value: 14 }
const debt = (...records: Violation[]) => parseComplexityDebt(JSON.stringify(records), limits)
const id = '["src/main.ts","Host.run","complexity"]'

describe('complexity ratchet fixtures', () => {
  it('matches legacy per-function identity across line moves', () => {
    expect(compareComplexity(debt(old), debt(old), [{ ...old, line: 55 }], limits)).toEqual([])
  })

  it('detects a higher observed score on the moved function', () => {
    expect(compareComplexity(debt(old), debt(old), [{ ...old, line: 55, value: 15 }], limits)).toEqual([
      { check: 'complexity', path: 'src/main.ts', line: 55, id, reason: 'worse' },
    ])
  })

  it('rejects enlarged allowances independently of observed scores', () => {
    const enlarged = { ...old, value: 15 }
    expect(compareComplexity(debt(old), debt(enlarged), [enlarged], limits)).toEqual([
      { check: 'complexity', path: 'src/main.ts', line: 5, id, reason: 'debt-growth' },
    ])
  })

  it('requires stale and improved allowances to be reconciled', () => {
    expect(compareComplexity(debt(old), debt(old), [{ ...old, value: 13 }], limits)).toEqual([
      { check: 'complexity', path: 'src/main.ts', line: 5, id, reason: 'improved' },
    ])
    expect(compareComplexity(debt(old), debt(old), [], limits)).toEqual([
      { check: 'complexity', path: 'src/main.ts', line: 5, id, reason: 'stale' },
    ])
    expect(compareComplexity(debt(old), debt(), [], limits)).toEqual([])
  })

  it('reports a newly observed rule separately from the existing allowance', () => {
    expect(compareComplexity(debt(old), debt(old), [old, { ...old, rule: 'sonarjs/cognitive-complexity' }], limits))
      .toEqual([{
        check: 'complexity', path: 'src/main.ts', line: 5,
        id: '["src/main.ts","Host.run","sonarjs/cognitive-complexity"]', reason: 'new',
      }])
  })

  it('rejects duplicate identities even when their lines differ', () => {
    const records = [old, { ...old, line: 55 }]
    expect(() => debt(...records)).toThrow('Duplicate complexity violation')
    expect(() => compareComplexity(debt(old), debt(old), records, limits)).toThrow('Duplicate complexity violation')
  })

  it('rejects malformed reports and preserves the analyzer rule-specific scores', () => {
    expect(complexityScore('complexity', "Function 'run' has a complexity of 14. Maximum allowed is 10."))
      .toEqual({ rule: 'complexity', value: 14 })
    expect(complexityScore('sonarjs/cognitive-complexity', 'Refactor this function to reduce its Cognitive Complexity from 12 to the 10 allowed.'))
      .toEqual({ rule: 'sonarjs/cognitive-complexity', value: 12 })
    expect(() => complexityScore('complexity', 'unknown output')).toThrow('Malformed analyzer score')
    expect(() => complexityScore(null, 'Parse error')).toThrow('Unexpected analyzer message')
    expect(() => debt({ ...old, file: '../outside.ts' })).toThrow('Malformed complexity violation')
    expect(() => compareComplexity(debt(), debt(), null, limits)).toThrow('Expected an array')
  })
})

it('agrees with the legacy script on the same debt and score fixture', async () => {
  const script = '../../../../scripts/check-complexity.mjs'
  const { compareDebt } = await import(script)
  const current = [{ ...old, line: 55, value: 15 }]
  expect(compareDebt([old], current)).toEqual({
    added: [], improved: [], stale: [], worsened: [{ prior: old, violation: current[0] }],
  })
  expect(compareComplexity(debt(old), debt(old), current, limits)).toEqual([
    { check: 'complexity', path: old.file, line: 55, id, reason: 'worse' },
  ])
})

it('keeps the size ratchet on its own rule limits and detects increased size debt', async () => {
  const script = '../../../../scripts/check-complexity.mjs'
  const { compareDebt } = await import(script)
  const limits = { 'max-lines': 500, 'max-lines-per-function': 80 }
  const prior = { ...old, rule: 'max-lines-per-function', value: 81 }
  const violation = { ...prior, line: 55, value: 82 }

  expect(compareDebt([prior], [violation], limits)).toEqual({
    added: [], improved: [], stale: [], worsened: [{ prior, violation }],
  })
  expect(() => compareDebt([prior], [{ ...violation, value: 80 }], limits)).toThrow('Invalid violation')
})
