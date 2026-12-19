import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'

export class SourceError extends Error {}

const maxBuffer = 256 * 1024 * 1024

export function canonicalRoot(root: string): string {
  const absolute = resolve(root)
  // Comparing both paths refuses intermediate symlinks as well as a symlink at the root.
  if (realpathSync(absolute) !== absolute) throw new SourceError('Symlink in root path')
  return absolute
}

function git(root: string, args: string[]): string {
  return execFileSync('git', ['--no-replace-objects', '--literal-pathspecs', ...args], {
    cwd: root, encoding: 'utf8', maxBuffer, stdio: ['ignore', 'pipe', 'pipe'],
  })
}

export function verifyRepository(root: string): void {
  if (resolve(git(root, ['rev-parse', '--show-toplevel']).replace(/\r?\n$/, '')) !== root) throw new SourceError('Expected repository root')
}

export function commitId(root: string, id: string): string {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(id)) throw new SourceError('Expected full commit ID')
  if (git(root, ['cat-file', '-t', id]).trim() !== 'commit') throw new SourceError('Expected a commit')
  return id
}

type ObjectEntry = { mode: string; blob: string }

function entry(record: string): [string, ObjectEntry] {
  const tab = record.indexOf('\t')
  const [mode, , blob] = record.slice(0, tab).split(' ')
  if (tab < 0 || !mode || !blob) throw new SourceError('Invalid tree record')
  return [record.slice(tab + 1), { mode, blob }]
}

export function snapshot(root: string, commit: string) {
  const records = git(root, ['ls-tree', '-rz', '--full-tree', commit]).split('\0').filter(Boolean)
  const files = new Map(records.map(entry))

  function blob(path: string): string {
    const object = files.get(path)
    if (!object || !/^100(?:644|755)$/.test(object.mode)) throw new SourceError('Expected regular file: ' + path)
    return object.blob
  }

  function read(path: string): string {
    return git(root, ['cat-file', 'blob', blob(path)])
  }

  function readMany(paths: string[], maxBytes?: number): [string, string][] {
    const result: [string, string][] = []
    // Bound subprocess output independently of the number of files in the repository.
    for (let index = 0; index < paths.length; index += 64) {
      const candidates = paths.slice(index, index + 64)
      const batch = maxBytes === undefined ? candidates : withinSize(root, candidates, candidates.map(blob), maxBytes)
      if (batch.length === 0) continue
      const ids = batch.map(blob)
      const bytes = execFileSync('git', ['--no-replace-objects', 'cat-file', '--batch'], {
        cwd: root, input: ids.join('\n') + '\n', maxBuffer, stdio: ['pipe', 'pipe', 'pipe'],
      })
      result.push(...unpack(batch, ids, bytes))
    }
    return result
  }

  function diff(path: string, base: string): string {
    return git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames',
      '--text', '--unified=0', base, commit, '--', path])
  }

  return { files, read, readMany, diff }
}

function withinSize(root: string, paths: string[], ids: string[], maxBytes: number): string[] {
  const output = execFileSync('git', ['--no-replace-objects', 'cat-file', '--batch-check'], {
    cwd: root, input: ids.join('\n') + '\n', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  })
  const headers = output.trimEnd().split('\n')
  return paths.filter((_, index) => {
    const [id, type, size] = headers[index]?.split(' ') ?? []
    if (id !== ids[index] || type !== 'blob' || size === undefined) throw new SourceError('Invalid blob header')
    return Number(size) <= maxBytes
  })
}

function unpack(paths: string[], ids: string[], bytes: Buffer): [string, string][] {
  let offset = 0
  return paths.map((path, index) => {
    const headerEnd = bytes.indexOf(10, offset)
    const [id, kind, length] = bytes.toString('ascii', offset, headerEnd).split(' ')
    const size = Number(length)
    const end = headerEnd + 1 + size
    if (headerEnd < offset || id !== ids[index] || kind !== 'blob' || !Number.isSafeInteger(size) || bytes[end] !== 10) {
      throw new SourceError('Incomplete blob stream')
    }
    const text = bytes.toString('utf8', headerEnd + 1, end)
    offset = end + 1
    return [path, text]
  })
}

export type Snapshot = ReturnType<typeof snapshot>

function segmentPattern(segment: string): string {
  return segment.split('*').map(piece => piece.replace(/[|\\{}()[\]^$+?.]/g, '\\$&')).join('[^/]*')
}

function trailingGlobstar(index: number): string {
  return index === 0 ? '.*' : '(?:/.*)?'
}

function glob(pattern: string): RegExp {
  const segments = pattern.split('/').filter((segment, index, all) => segment !== '**' || all[index - 1] !== '**')
  const parts = segments.map((segment, index) => {
    if (segment === '**') {
      // A globstar can consume zero entire segments, including the adjoining separator.
      if (index === segments.length - 1) return trailingGlobstar(index)
      return (index === 0 ? '' : '/') + '(?:[^/]+/)*'
    }
    const slash = index > 0 && segments[index - 1] !== '**' ? '/' : ''
    return slash + segmentPattern(segment)
  })
  return new RegExp('^' + parts.join('') + '$', 's')
}

export function matcher(patterns: readonly string[]): (path: string) => boolean {
  const expressions = patterns.map(glob)
  return path => expressions.some(expression => expression.test(path))
}

function within(path: string, root: string): boolean {
  return root === '.' || path.startsWith(root + '/')
}

export function selection(roots: readonly string[], include: readonly string[], exclude: readonly string[]) {
  const included = matcher(include)
  const excluded = matcher(exclude)
  return (path: string) => roots.some(root => within(path, root)) && included(path) && !excluded(path)
}

export function verifyRoots(tree: Snapshot, roots: readonly string[]): void {
  const paths = [...tree.files.keys()]
  for (const root of roots) {
    if (!paths.some(path => within(path, root))) throw new SourceError('Missing source directory: ' + root)
  }
}

export function verifySourceFiles(tree: Snapshot, paths: readonly string[]): void {
  for (const path of paths) {
    if (!/^100(?:644|755)$/.test(tree.files.get(path)!.mode)) throw new SourceError('Expected regular source: ' + path)
  }
}
