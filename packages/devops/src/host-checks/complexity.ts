import { parseUniqueJson, type Finding, type HostProfile } from './profile.js'

export type Limits = NonNullable<HostProfile['complexity']>
export type Rule = 'complexity' | 'sonarjs/cognitive-complexity'
export type Violation = { file: string; function: string; line: number; rule: Rule; value: number }

function validPath(file: unknown): file is string {
  return typeof file === 'string' && /^[^\\:\x00-\x1f\x7f]+$/.test(file)
    && file.split('/').every(part => part && part !== '.' && part !== '..')
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function ruleLimit(rule: Rule, limits: Limits): number {
  return rule === 'complexity' ? limits.cyclomatic : limits.cognitive
}

function isRule(value: unknown): value is Rule {
  return value === 'complexity' || value === 'sonarjs/cognitive-complexity'
}

function isViolation(value: unknown, limits: Limits): value is Violation {
  if (!value || typeof value !== 'object') return false
  const record = value as Partial<Violation>
  const exactFields = Object.keys(value).length === 5
  const named = typeof record.function === 'string' && record.function.length > 0
  return exactFields && named && validPath(record.file) && positiveInteger(record.line)
    && isRule(record.rule) && positiveInteger(record.value) && record.value > ruleLimit(record.rule, limits)
}

function identify(violation: Violation): string {
  return JSON.stringify([violation.file, violation.function, violation.rule])
}

function index(records: unknown, limits: Limits): Map<string, Violation> {
  if (!Array.isArray(records)) throw new TypeError('Expected an array of complexity violations')
  const byId = new Map<string, Violation>()
  for (const record of records) {
    if (!isViolation(record, limits)) throw new TypeError('Malformed complexity violation')
    const id = identify(record)
    // Ambiguous duplicates would let two records share one allowance.
    if (byId.has(id)) throw new TypeError('Duplicate complexity violation')
    byId.set(id, record)
  }
  return byId
}

export function parseComplexityDebt(json: string, limits: Limits): Map<string, Violation> {
  return index(parseUniqueJson(json), limits)
}

function finding(record: Violation, reason: Finding['reason']): Finding {
  return { check: 'complexity', path: record.file, line: record.line, id: identify(record), reason }
}

function growth(base: ReadonlyMap<string, Violation>, head: ReadonlyMap<string, Violation>): Finding[] {
  const findings: Finding[] = []
  for (const [id, record] of head) {
    const prior = base.get(id)
    if (!prior || record.value > prior.value) findings.push(finding(record, 'debt-growth'))
  }
  return findings
}

function changed(record: Violation, prior: Violation | undefined): Finding[] {
  if (!prior) return [finding(record, 'new')]
  if (record.value > prior.value) return [finding(record, 'worse')]
  // Keep grandfathered scores exact so a later regression cannot hide behind an old allowance.
  if (record.value < prior.value) return [finding(record, 'improved')]
  return []
}

/** Compare actual violations with permitted values; duplicates cannot share an allowance. */
export function compareComplexity(
  base: ReadonlyMap<string, Violation>,
  head: ReadonlyMap<string, Violation>,
  current: unknown,
  limits: Limits,
): Finding[] {
  const actual = index(current, limits)
  const findings = growth(base, head)
  for (const [id, record] of actual) findings.push(...changed(record, head.get(id)))
  for (const [id, record] of head) {
    if (!actual.has(id)) findings.push(finding(record, 'stale'))
  }
  return findings
}

export function complexityScore(rule: unknown, message: unknown): { rule: Rule; value: number } {
  if (!isRule(rule) || typeof message !== 'string') throw new TypeError('Unexpected analyzer message')
  const pattern = rule === 'complexity' ? /complexity of (\d+)/ : /Complexity from (\d+) to/
  const match = pattern.exec(message)
  const value = Number(match?.[1])
  if (!positiveInteger(value)) throw new TypeError('Malformed analyzer score')
  return { rule, value }
}

export function compareLegacyDebt(debt: unknown, current: unknown, limits: Limits) {
  const allowed = index(debt, limits)
  const actual = index(current, limits)
  const added: Violation[] = []
  const worsened: { prior: Violation; violation: Violation }[] = []
  const improved: { prior: Violation; violation: Violation }[] = []
  for (const [identity, violation] of actual) {
    const prior = allowed.get(identity)
    const [difference] = changed(violation, prior)
    if (difference?.reason === 'new') added.push(violation)
    if (prior && difference?.reason === 'worse') worsened.push({ prior, violation })
    if (prior && difference?.reason === 'improved') improved.push({ prior, violation })
  }
  const stale = [...allowed].filter(([identity]) => !actual.has(identity)).map(([, violation]) => violation)
  return { added, worsened, improved, stale }
}
