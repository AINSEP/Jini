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
