import { compareComplexity, parseComplexityDebt, type Limits } from './complexity.js'
import { additionalCorpus, headCorpus, whyInputs } from './corpus.js'
import { parseHostProfile, type CheckId, type CheckResult, type Finding, type HostProfile } from './profile.js'
import { canonicalRoot, commitId, matcher, selection, snapshot, SourceError, verifyRepository, verifyRoots, verifySourceFiles } from './source.js'
import { compareWhyComments, findLostBlocks, parseWhyCommentsDebt } from './why-comments.js'

export { parseHostProfile }
export * from './duplicate-tools.js'
export type { CheckId, CheckResult, Finding, HostProfile }

type Input = { root: string; profile: HostProfile; base: string; head: string; check?: CheckId }
type ErrorCode = Extract<CheckResult, { exit: 2 }>['error']

function error(code: ErrorCode): CheckResult {
  return { version: 1, exit: 2, error: code }
}

function prepare(input: Input, profile: HostProfile) {
  const root = canonicalRoot(input.root)
  verifyRepository(root)
  const baseId = commitId(root, input.base)
  const headId = commitId(root, input.head)
  const base = snapshot(root, baseId)
  const head = snapshot(root, headId)
  const selected = selection(profile.roots, profile.include, profile.exclude)
  verifyRoots(head, profile.roots)
  const paths = [...head.files.keys()].filter(selected)
  if (!paths.length) throw new SourceError('No source selected')
  verifySourceFiles(head, paths)
  return { root, baseId, headId, base, head, selected, paths }
}

type Run = ReturnType<typeof prepare>

function debtPair<T>(run: Run, path: string, parse: (json: string) => T): [T, T] {
  try {
    return [parse(run.base.read(path)), parse(run.head.read(path))]
  } catch {
    // Both baselines are required inputs. Invalid debt must never become an empty allowance.
    throw new SourceError('Cannot read debt at both commits')
  }
}

async function complexityFindings(run: Run, limits: Limits): Promise<Finding[]> {
  const [base, head] = debtPair(run, limits.debt, json => parseComplexityDebt(json, limits))
  const files = run.head.readMany(run.paths)
  const { createComplexityAnalyzer } = await import('./analyzer.js')
  const analyze = createComplexityAnalyzer(run.root, limits)
  const current = []
  for (const [path, text] of files) current.push(...await analyze(path, text))
  return compareComplexity(base, head, current, limits)
}

function whyFindings(run: Run, profile: HostProfile, policy: NonNullable<HostProfile['whyComments']>): Finding[] {
  const [base, head] = debtPair(run, policy.debt, parseWhyCommentsDebt)
  const excluded = matcher(profile.corpusExclude)
  const currentTexts = headCorpus(run.head, excluded)
  currentTexts.push(...policy.additionalRoots.flatMap(dir => additionalCorpus(run.root, dir, excluded)))
  const inputs = whyInputs(run.baseId, run.base, run.head, run.selected, excluded)
  return compareWhyComments(base, head, policy.debt, findLostBlocks({ ...inputs, currentTexts }))
}

function disabled(profile: HostProfile, check: CheckId | undefined): boolean {
  if (check === undefined) return false
  if (check === 'complexity') return profile.complexity === undefined
  if (check === 'why-comments') return profile.whyComments === undefined
  return true
}

function order(a: string, b: string): number {
  return a < b ? -1 : Number(a > b)
}

function compareFindings(a: Finding, b: Finding): number {
  return order(a.check, b.check) || order(a.path, b.path) || a.line - b.line || order(a.id, b.id)
}

async function collect(run: Run, profile: HostProfile, check: CheckId | undefined): Promise<Finding[]> {
  const findings: Finding[] = []
  // Capture the external corpus before asynchronous analysis can yield to other work.
  const why = profile.whyComments && check !== 'complexity' ? whyFindings(run, profile, profile.whyComments) : []
  if (profile.complexity && check !== 'why-comments') findings.push(...await complexityFindings(run, profile.complexity))
  findings.push(...why)
  return findings.sort(compareFindings)
}

function sourceFailure(cause: unknown): boolean {
  // Synchronous Git and filesystem errors expose a code or status. Analyzer failures are separate.
  return cause instanceof SourceError || (cause instanceof Error && ('code' in cause || 'status' in cause))
}

export async function runHostChecks(input: Input): Promise<CheckResult> {
  let profile: HostProfile
  try {
    profile = parseHostProfile(JSON.stringify(input.profile))
  } catch {
    return error('profile')
  }
  if (disabled(profile, input.check)) return error('profile')

  let run: Run
  try {
    run = prepare(input, profile)
  } catch {
    return error('source')
  }
  try {
    const findings = await collect(run, profile, input.check)
    return { version: 1, exit: findings.length ? 1 : 0, base: run.baseId, head: run.headId, findings }
  } catch (cause) {
    return error(sourceFailure(cause) ? 'source' : 'analyzer')
  }
}

export { debtAtBase, resolveDebtBase, resolveTrustedDebtBase, type DebtBaseOptions } from './debt-base.js'
export { compareDebt, exactRenames, findingBaseline, findingRows, parseFindingBaseline, readFindingRows,
  type FindingBaseline, type FindingRow, type GuardFinding } from './finding-ratchet.js'
export {
  blockId, buildCorpus, classifyBlock, commentLines, containment, deletedBlocks, findLostBlocks, findSurvivors,
  normalizeText, parseWhyCommentsDiff, type CorpusText, type LostCommentBlock, type RemovedFile,
} from './why-comments.js'
export { extractComments } from './why-comments-lexer.js'
export { scanGitRationale, scanRationale, type GitRationaleOptions, type RationaleSources } from './rationale.js'
export { reviewFileRewordings } from './file-rewordings.js'
