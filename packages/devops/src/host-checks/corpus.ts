import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalRoot, SourceError, type Snapshot } from './source.js'
import type { CorpusText, RemovedFile } from './why-comments.js'

const maxTextBytes = 2 * 1024 * 1024
const skip = /(\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|woff2?|ttf|eot|mp[34]|wasm|node|db|sqlite|lock)$|(^|\/)(package-lock\.json|pnpm-lock\.yaml)$)/i
const source = /\.(ts|tsx|mjs|js)$/

function textInput(text: string): boolean {
  return Buffer.byteLength(text) <= maxTextBytes && !text.slice(0, 8000).includes('\0')
}

export function headCorpus(head: Snapshot, excluded: (path: string) => boolean): CorpusText[] {
  const paths = [...head.files.keys()].filter(path => !excluded(path) && !skip.test(path))
  return head.readMany(paths, maxTextBytes).flatMap(([path, text]) => textInput(text) ? [{ path, text, own: true }] : [])
}

export function additionalCorpus(root: string, directory: string, excluded: (path: string) => boolean): CorpusText[] {
  const base = canonicalRoot(join(root, directory))

  function collect(path: string, relative: string): CorpusText[] {
    if (excluded(relative)) return []
    const stat = lstatSync(path)
    // Never follow workspace or corpus links, even when they appear to resolve inside the root.
    if (stat.isSymbolicLink()) throw new SourceError('Corpus contains a symlink')
    if (stat.isDirectory()) return walk(path, relative)
    if (!stat.isFile() || stat.size > maxTextBytes || skip.test(relative)) return []
    const text = readFileSync(path, 'utf8')
    return textInput(text) ? [{ path: relative, text }] : []
  }

  function walk(path: string, relative: string): CorpusText[] {
    // Repository metadata is outside the corpus and can contain historical versions of comments.
    return readdirSync(path).filter(name => name !== '.git')
      .flatMap(name => collect(join(path, name), relative ? relative + '/' + name : name))
  }

  return walk(base, '')
}

function readHunk(line: string): [number, number][] {
  const match = /^@@ -(\d+)(?:,(\d+))? \+/.exec(line)
  if (!match) return []
  const start = Number(match[1])
  return [[start, start + Number(match[2] ?? 1) - 1]]
}

function patchBody(diff: string): string[] {
  const lines = diff.split('\n')
  const firstHunk = lines.findIndex(line => line.startsWith('@@ '))
  return firstHunk < 0 ? [] : lines.slice(firstHunk)
}

function changedSource(path: string, base: Snapshot, head: Snapshot): boolean {
  return source.test(path) && base.files.get(path)?.blob !== head.files.get(path)?.blob
}

export function whyInputs(
  baseId: string, base: Snapshot, head: Snapshot,
  selected: (path: string) => boolean, excluded: (path: string) => boolean,
) {
  const files: RemovedFile[] = []
  const addedTexts: string[] = []
  const paths = new Set([...base.files.keys(), ...head.files.keys()])
  const changed = [...paths].filter(path => changedSource(path, base, head))
  for (const path of changed) {
    const isSelected = selected(path)
    const canSurvive = !excluded(path)
    if (!isSelected && !canSurvive) continue
    const lines = patchBody(head.diff(path, baseId))
    if (isSelected && base.files.has(path)) files.push({ oldPath: path, oldSource: base.read(path), ranges: lines.flatMap(readHunk) })
    // Excluded reports must not count as survival, including in diff fragments.
    if (canSurvive) addedTexts.push(lines.filter(line => line.startsWith('+')).map(line => line.slice(1)).join('\n'))
  }
  return { files, addedTexts }
}
