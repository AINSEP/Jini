import { git, resolveCommit } from './git.js'
import { snapshot } from './source.js'

export interface DebtBaseOptions<T> {
  baseRef?: string
  firstCommit?: string
  parse?: (source: string) => T
  whenMissing?: (read: (file: string) => string | null) => T | null
}

function parentRef(firstCommit: string): string {
  // A caller-supplied first commit is resolved separately from its parent expression.
  return `${firstCommit}^`
}

export function resolveDebtBase(root: string, baseRef = 'HEAD', firstCommit = ''): string {
  const ref = baseRef || 'HEAD'
  // A zero push base represents the parent of the first commit introduced by the push.
  if (/^0+$/.test(ref)) return resolveCommit(root, parentRef(firstCommit ? resolveCommit(root, firstCommit) : 'HEAD'))
  return resolveCommit(root, ref)
}

export function resolveTrustedDebtBase(root: string, baseRef: string, firstCommit?: string): string {
  if (git(root, ['rev-parse', '--is-shallow-repository']).trim() !== 'false') {
    throw new Error('Guard history is shallow. Fetch full history and the trusted integration base.')
  }
  if (!baseRef) throw new Error('A trusted integration base is required.')
  if (/^0+$/.test(baseRef) && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(firstCommit ?? '')) {
    throw new Error('A zero base requires the trusted first commit ID.')
  }
  const base = resolveDebtBase(root, baseRef, firstCommit)
  git(root, ['merge-base', '--is-ancestor', base, 'HEAD'])
  return base
}

export function debtAtBase<T = unknown>(
  { root, file }: { root: string; file: string },
  { baseRef, firstCommit, parse, whenMissing }: DebtBaseOptions<T> = {},
): T | null {
  const tree = snapshot(root, resolveDebtBase(root, baseRef, firstCommit))
  const read = (path: string) => tree.files.has(path) ? tree.read(path) : null
  const source = read(file)
  // Adoption derives its ceiling from the same committed tree as the missing debt file.
  if (source === null) return whenMissing?.(read) ?? null
  return parse ? parse(source) : JSON.parse(source) as T
}
