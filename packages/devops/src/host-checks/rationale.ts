import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { changedPaths, git, resolveCommit } from './git.js'
import { canonicalRoot, snapshot, verifyRepository } from './source.js'
import { classifyBlock, type CorpusText } from './why-comments.js'
import { extractComments } from './why-comments-lexer.js'
import type { GuardFinding } from './finding-ratchet.js'

const sourceExtension = /\.[cm]?[jt]s$|\.[jt]sx$/u

function rationale(text: string) {
  return extractComments(text).flatMap(block => {
    const identity = classifyBlock(block.text)
    return 'skip' in identity ? [] : [{ ...identity, line: block.startLine }]
  })
}

export interface RationaleSources {
  /** Base contents of modified and renamed paths, excluding whole-file deletions. */
  changedBase: readonly CorpusText[]
  /** Host-selected maintained source at the target, including new working files. */
  current: readonly CorpusText[]
}

export function scanRationale({ changedBase, current }: RationaleSources): GuardFinding[] {
  const surviving = new Set(current.filter(({ path }) => sourceExtension.test(path))
    .flatMap(({ text }) => rationale(text).map(block => block.normalized)))
  return changedBase.filter(({ path }) => sourceExtension.test(path)).flatMap(({ path, text }) => rationale(text)
    .filter(block => !surviving.has(block.normalized))
    .map(({ normalized, id, line }) => ({
      rule: 'why/lost-rationale', file: path, key: id, related: [], value: 1, line,
      message: `Preserve this rationale in maintained source: ${normalized}`,
    })))
}

export interface GitRationaleOptions {
  root: string
  baseRef: string
  /** Omit for the worktree, or supply a commit/ref to scan its committed source. */
  targetRef?: string
  include: (path: string) => boolean
  /** Optional separate scope for base candidates. */
  includeBase?: (path: string) => boolean
}

function worktreeSource(root: string, path: string): CorpusText[] {
  const absolute = resolve(root, path)
  // Deleted tracked files still appear in ls-files. Symlinks are outside the source contract.
  if (!lstatSync(absolute, { throwIfNoEntry: false })?.isFile() || realpathSync(absolute) !== absolute) return []
  return [{ path, text: readFileSync(absolute, 'utf8') }]
}

function workingCorpus(root: string, include: (path: string) => boolean): CorpusText[] {
  const names = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  return [...new Set(names.split('\0').filter(path => sourceExtension.test(path) && include(path)))]
    .sort().flatMap(path => worktreeSource(root, path))
}

function basePaths(changes: ReturnType<typeof changedPaths>, include: (path: string) => boolean): string[] {
  return changes.flatMap(change => {
    // A rename still has maintained code. Whole-file deletions and additions have no candidate.
    const path = change.previousPath ?? change.path
    if (!/^[MRT]/.test(change.status) || !sourceExtension.test(path) || !include(path)) return []
    return [path]
  })
}

export function scanGitRationale(options: GitRationaleOptions): GuardFinding[] {
  const root = canonicalRoot(options.root)
  verifyRepository(root)
  const base = resolveCommit(root, options.baseRef)
  const target = options.targetRef === undefined ? undefined : resolveCommit(root, options.targetRef)
  const changes = changedPaths(root, base, { renames: 'similar', ...(target === undefined ? {} : { target }) })
  const paths = basePaths(changes, options.includeBase ?? options.include)
  if (!paths.length) return []
  const changedBase = snapshot(root, base).readMany(paths).map(([path, text]) => ({ path, text }))
  const current = target === undefined ? workingCorpus(root, options.include) : committedCorpus(root, target, options.include)
  return scanRationale({ changedBase, current })
}

function committedCorpus(root: string, commit: string, include: (path: string) => boolean): CorpusText[] {
  const tree = snapshot(root, commit)
  const paths = [...tree.files].filter(([path, entry]) =>
    /^100(?:644|755)$/.test(entry.mode) && sourceExtension.test(path) && include(path)).map(([path]) => path)
  return tree.readMany(paths).map(([path, text]) => ({ path, text }))
}

interface RemovedRationale {
  file: string
  line: number
  id: string
  normalized: string
}

function blocks(files: readonly CorpusText[]): RemovedRationale[] {
  return files.filter(file => sourceExtension.test(file.path)).flatMap(file =>
    rationale(file.text).map(block => ({ file: file.path, ...block })))
}

/** Each committed pair links normalized block ids. A replacement must still be
 * present in a source comment, independently of the ledger itself. */
export function reviewRationale({ changedBase, current }: RationaleSources, {
  rewordings = [],
}: { rewordings?: readonly { from: string; to: string }[] } = {}) {
  const present = new Set(blocks(current).map(block => block.id))
  const removed = blocks(changedBase).filter(block => !present.has(block.id))
  const lost = new Set(removed.map(block => block.id))
  const matched = new Set<string>()
  const stale = rewordings.filter(({ from, to }) => {
    if (!lost.has(from) || !present.has(to) || matched.has(from)) return true
    matched.add(from)
    return false
  })
  return { removed, missing: removed.filter(block => !matched.has(block.id)), stale }
}

/** Read the ledger and maintained source from the same committed tree.
 * Ledger format is a JSON array of {from, to} block ids for the selected range. */
export function reviewCommittedRationale(options: GitRationaleOptions & { targetRef: string; rewordingsPath: string }) {
  const root = canonicalRoot(options.root)
  verifyRepository(root)
  const base = resolveCommit(root, options.baseRef)
  const target = resolveCommit(root, options.targetRef)
  const paths = basePaths(changedPaths(root, base, { renames: 'similar', target }), options.includeBase ?? options.include)
  const changedBase = snapshot(root, base).readMany(paths).map(([path, text]) => ({ path, text }))
  const current = committedCorpus(root, target, options.include)
  const rewordings: unknown = JSON.parse(snapshot(root, target).read(options.rewordingsPath))
  if (!Array.isArray(rewordings) || !rewordings.every(isRewording)) throw new TypeError('Expected rationale id pairs')
  return reviewRationale({ changedBase, current }, { rewordings })
}

function isRewording(value: unknown): value is { from: string; to: string } {
  if (!value || typeof value !== 'object' || !('from' in value) || !('to' in value)) return false
  const id = /^[a-f0-9]{12}$/u
  return typeof value.from === 'string' && id.test(value.from) && typeof value.to === 'string' && id.test(value.to)
}
