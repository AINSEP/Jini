import { execFileSync } from 'node:child_process'

export function git(root: string, args: readonly string[]): string {
  return execFileSync('git', ['--no-replace-objects', '--literal-pathspecs', ...args], {
    cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  })
}

export function resolveCommit(root: string, ref: string): string {
  return git(root, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).trim()
}

export interface ChangedPath {
  status: string
  path: string
  previousPath?: string
}

export interface GitDiffOptions {
  target?: string
  renames?: 'similar' | 'exact'
  filter?: string
}

export function changedPaths(root: string, base: string, options: GitDiffOptions = {}): ChangedPath[] {
  const { target, renames, filter } = options
  const renameArgs = renames ? ['--find-renames=' + (renames === 'exact' ? '100%' : '50%'), '-l0'] : ['--no-renames']
  const fields = git(root, ['diff', '--name-status', '-z', ...renameArgs,
    ...(filter ? ['--diff-filter=' + filter] : []), base, ...(target ? [target] : []), '--']).split('\0')
  const changes: ChangedPath[] = []
  for (let index = 0; index < fields.length - 1;) {
    const status = fields[index]!
    const path = fields[index + 1]!
    index += 2
    // Rename and copy records carry both paths even when a filename contains whitespace.
    if (/^[RC]/.test(status)) {
      changes.push({ status, previousPath: path, path: fields[index]! })
      index += 1
    } else {
      changes.push({ status, path })
    }
  }
  return changes
}
