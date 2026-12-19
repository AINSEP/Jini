import { changedPaths, resolveCommit } from './git.js'

export interface FindingRow {
  rule: string
  file: string
  key: string
  related: readonly string[]
  value: number
}

export interface GuardFinding extends FindingRow {
  line?: number
  column?: number
  message?: string
}

function identity({ rule, file, key, related }: FindingRow): string {
  return JSON.stringify([rule, file, key, related])
}

function compareRows(left: FindingRow, right: FindingRow): number {
  const a = identity(left)
  const b = identity(right)
  // Use code-point ordering so snapshots are independent of the host locale.
  if (a === b) return right.value - left.value
  return a < b ? -1 : 1
}

export function findingRows(findings: readonly FindingRow[]): FindingRow[] {
  return findings.map(({ rule, file, key, related, value }) => ({
    rule, file, key, related: [...related], value,
  })).sort(compareRows)
}

function isFindingRow(value: unknown): value is FindingRow {
  if (!value || typeof value !== 'object') return false
  const row = value as Partial<FindingRow>
  return hasFindingIdentity(row) && typeof row.value === 'number' && Number.isSafeInteger(row.value) && row.value >= 1
}

function hasFindingIdentity(row: Partial<FindingRow>): boolean {
  return [row.rule, row.file, row.key].every(part => typeof part === 'string') &&
    Array.isArray(row.related) && row.related.every(part => typeof part === 'string')
}

export function readFindingRows(rows: unknown): FindingRow[] {
  if (!Array.isArray(rows) || !rows.every(isFindingRow)) throw new TypeError('Invalid finding baseline rows')
  return findingRows(rows)
}

export interface FindingBaseline {
  version: 1
  source: string
  findings: FindingRow[]
  sizes: Record<string, unknown>
}

export function findingBaseline(source: string, findings: readonly FindingRow[], sizes: Record<string, unknown>): FindingBaseline {
  return { version: 1, source, findings: findingRows(findings), sizes }
}

export function parseFindingBaseline(text: string, source: string): FindingBaseline {
  const raw = JSON.parse(text) as Partial<FindingBaseline> | null
  if (raw?.version !== 1 || raw.source !== source) throw new TypeError('Invalid finding baseline version or source')
  const { sizes } = raw
  // Legacy baselines carry a separate size ledger that must survive a round trip.
  if (!sizes || typeof sizes !== 'object' || Array.isArray(sizes)) throw new TypeError('Invalid finding baseline sizes')
  return { version: 1, source, findings: readFindingRows(raw.findings), sizes }
}

export function exactRenames(root: string, base: string, target?: string): Map<string, string> {
  const resolvedTarget = target === undefined ? {} : { target: resolveCommit(root, target) }
  const changes = changedPaths(root, resolveCommit(root, base), { ...resolvedTarget, renames: 'exact', filter: 'R' })
  return new Map(changes.flatMap(change =>
    change.status === 'R100' && change.previousPath !== undefined ? [[change.previousPath, change.path]] : []))
}

function rekey(row: FindingRow, renames: ReadonlyMap<string, string>): FindingRow {
  return { ...row, file: renames.get(row.file) ?? row.file, related: row.related.map(file => renames.get(file) ?? file) }
}

function excess<T extends FindingRow>(rows: readonly T[], ceiling: readonly FindingRow[]): T[] {
  const available = new Map<string, number[]>()
  for (const row of [...ceiling].sort(compareRows)) {
    const key = identity(row)
    const weights = available.get(key) ?? []
    weights.push(row.value)
    available.set(key, weights)
  }
  // Pair the heaviest duplicate rows first, consuming each allowance at most once.
  return [...rows].sort(compareRows).filter(row => row.value > (available.get(identity(row))?.shift() ?? 0))
}

export function compareDebt<A extends FindingRow, P extends FindingRow>({
  actual, proposed, trusted, renames = new Map(),
}: {
  actual: readonly A[]
  proposed: readonly P[]
  trusted: readonly FindingRow[]
  renames?: ReadonlyMap<string, string>
}) {
  const ceiling = trusted.map(row => rekey(row, renames))
  return {
    regressions: excess(actual, ceiling),
    raised: excess(proposed, ceiling),
    missing: excess(actual, proposed),
    stale: excess(proposed, actual),
  }
}
