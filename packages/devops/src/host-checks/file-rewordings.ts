import { resolveCommit } from './git.js'
import { canonicalRoot, snapshot, verifyRepository } from './source.js'
import { classifyBlock, type LostCommentBlock } from './why-comments.js'
import { extractComments } from './why-comments-lexer.js'

type Rewording = { file: string; from: string; to: string }

function parseEntry(value: unknown): Rewording {
  if (!value || typeof value !== 'object') throw new TypeError('Expected a rationale rewording')
  const { file, from, to } = value as Partial<Rewording>
  const id = /^[a-f0-9]{12}$/u
  const validId = (value: unknown): value is string => typeof value === 'string' && id.test(value)
  if (!file || typeof file !== 'string' || !validId(from) || !validId(to)) throw new TypeError('Expected a file and two rationale IDs')
  return { file, from, to }
}

function commentIds(source: string) {
  return new Set(extractComments(source).flatMap(({ text }) => {
    const block = classifyBlock(text)
    return 'skip' in block ? [] : [block.id]
  }))
}

/** Match structured removals against a committed JSON array of {file, from, to} block IDs.
 * Read both the ledger and the replacement comments from the same immutable tree. */
export function reviewFileRewordings({ root, targetRef, rewordingsPath, removed }: {
  root: string; targetRef: string; rewordingsPath: string
  removed: readonly LostCommentBlock[]
}, _options = {}) {
  const directory = canonicalRoot(root)
  verifyRepository(directory)
  const tree = snapshot(directory, resolveCommit(directory, targetRef))
  const raw: unknown = JSON.parse(tree.read(rewordingsPath))
  if (!Array.isArray(raw)) throw new TypeError('Expected an array of rationale rewordings')
  const entries = raw.map(parseEntry)
  const paths = new Set(removed.map(block => block.file))
  const current = new Map(tree.readMany([...paths].filter(path => tree.files.has(path)))
    .map(([path, source]) => [path, commentIds(source)] as const))
  const key = (file: string, id: string) => JSON.stringify([file, id])
  const missing = new Set(removed.map(block => key(block.file, block.id)))
  const stale = entries.filter(({ file, from, to }) => {
    const ids = current.get(file)
    if (!ids?.has(to) || ids.has(from)) return true
    return !missing.delete(key(file, from))
  })
  return { missing: removed.filter(block => missing.has(key(block.file, block.id))), stale }
}
