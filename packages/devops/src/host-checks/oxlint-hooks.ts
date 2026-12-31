import { projectRoot } from '../generated-app-checks/compiler.js'
import { sourceMap } from '../generated-app-checks/sources.js'
import { stagedOxlint } from '../generated-app-checks/staged-oxlint.js'
import { fingerprint } from './guard-ast.js'
import { scanHookSource } from './hook-injection.js'
import type { GuardFinding } from './finding-ratchet.js'

type HostRule = 'error' | 'warn' | readonly ['error' | 'warn', ...unknown[]]

/** Apply hook injection and Oxlint's React checks to the same source snapshot.
 * The key follows the expression across moves. Coordinates are for display only. */
export async function checkOxlintHooks({ sources }: { sources: Readonly<Record<string, string>> }, {
  rules = {},
}: { rules?: Readonly<Record<string, HostRule>> } = {}): Promise<GuardFinding[]> {
  const files = sourceMap(sources)
  const diagnostics = await stagedOxlint(files, {
    plugins: ['react'],
    rules: { 'react/rules-of-hooks': 'error', 'react/exhaustive-deps': 'error', ...rules },
  })
  const hooks = [...files].flatMap(([path, text]) => scanHookSource(path.slice(projectRoot.length), text))
  const lint = diagnostics.map(item => {
    const file = item.filename.replace(/^\.\//u, '')
    const span = item.labels?.[0]?.span
    const source = files.get(projectRoot + file)
    if (!source || !item.code) throw new Error('Oxlint returned a diagnostic outside the staged source.')
    const expression = spanText(source, span)
    return {
      rule: item.code, file, message: item.message, key: fingerprint(item.code + ' ' + expression),
      value: 1, related: [], line: span?.line ?? 1, column: span?.column ?? 1,
    }
  })
  return [...hooks, ...lint]
}

function spanText(source: string, span?: { offset?: number; length?: number }) {
  const offset = span?.offset ?? 0
  return Buffer.from(source).subarray(offset, offset + (span?.length ?? 0)).toString()
}
