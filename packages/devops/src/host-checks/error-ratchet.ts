import { debtAtBase } from './debt-base.js'
import { scanErrorSource, type ErrorCopyPolicy } from './error-copy.js'
import { compareDebt, exactRenames, findingRows, readFindingRows, type FindingRow, type GuardFinding } from './finding-ratchet.js'
import { resolveCommit } from './git.js'
import { snapshot } from './source.js'
import type { CorpusText } from './why-comments.js'

export interface ErrorRatchetOptions {
  root: string
  baselinePath: string
  baseRef: string
  adoptionRef: string
  /** Marker of existing baseline rows, defaulting to the supplied adoption ref. */
  adoptionSource?: string
  current: readonly CorpusText[]
  include: (path: string) => boolean
  policy?: ErrorCopyPolicy
  /** Working baseline JSON, or undefined for a missing file. */
  proposed?: string
  /** Compare a baseline generated from current findings and return it for the host to write. */
  prepare?: boolean
}

export function parseErrorBaseline(text: string, adoptionSource: string): FindingRow[] {
  const raw = JSON.parse(text) as { source?: unknown; findings?: unknown } | null
  if (raw?.source !== adoptionSource) throw new TypeError('Invalid error baseline source')
  return readFindingRows(raw.findings)
}

function historicFindings(options: ErrorRatchetOptions, adoption: string): GuardFinding[] {
  const tree = snapshot(options.root, adoption)
  const paths = [...tree.files].filter(([file, entry]) =>
    /^100(?:644|755)$/.test(entry.mode) && options.include(file)).map(([file]) => file)
  return tree.readMany(paths).flatMap(([file, text]) => scanErrorSource(file, text, options.policy))
}

function proposedRows(options: ErrorRatchetOptions, source: string, actual: readonly GuardFinding[]) {
  if (options.prepare) return findingRows(actual)
  return options.proposed === undefined ? [] : parseErrorBaseline(options.proposed, source)
}

export function checkErrorRatchet(options: ErrorRatchetOptions) {
  const { root, baselinePath, baseRef, adoptionRef } = options
  const source = options.adoptionSource ?? adoptionRef
  const actual = options.current.filter(({ path }) => options.include(path))
    .flatMap(({ path, text }) => scanErrorSource(path, text, options.policy))
  const proposed = proposedRows(options, source, actual)
  const location = { root, file: baselinePath }
  const parse = (text: string) => parseErrorBaseline(text, source)
  const base = resolveCommit(root, baseRef)
  const head = resolveCommit(root, 'HEAD')
  const baseRows = debtAtBase(location, { baseRef: base, parse })
  const headRows = debtAtBase(location, { baseRef: head, parse })
  // Historic source sets the first ceiling only while the trusted tree lacks a baseline.
  const ceiling = baseRows === null ? resolveCommit(root, adoptionRef) : base
  const trusted = baseRows ?? historicFindings(options, ceiling)
  const compared = compareDebt({ actual, proposed, trusted, renames: exactRenames(root, ceiling) })
  // A previously tightened HEAD allowance also bounds edits to the working baseline.
  if (headRows !== null) {
    const headComparison = compareDebt({ actual: [], proposed, trusted: headRows, renames: exactRenames(root, head) })
    compared.raised.push(...headComparison.raised)
  }
  return { ...compared, baseline: { source, findings: proposed } }
}
