export type CheckId = 'complexity' | 'why-comments'

export type HostProfile = {
  version: 1
  roots: readonly string[]
  include: readonly string[]
  exclude: readonly string[]
  corpusExclude: readonly string[]
  complexity?: { debt: string; cyclomatic: number; cognitive: number }
  whyComments?: { debt: string; additionalRoots: readonly string[] }
}

export type Finding = {
  check: CheckId
  path: string
  line: number
  id: string
  reason: 'new' | 'worse' | 'stale' | 'improved' | 'removed' | 'debt-growth'
}

export type CheckResult =
  | { version: 1; exit: 0 | 1; base: string; head: string; findings: readonly Finding[] }
  | { version: 1; exit: 2; error: 'usage' | 'profile' | 'source' | 'analyzer' }

function invalid(message: string): never {
  throw new TypeError(message)
}

function parseJson(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return invalid('Invalid JSON')
  }
}

function addKey(scope: Set<string>, literal: string): void {
  const key: string = JSON.parse(literal)
  if (scope.has(key)) invalid('Duplicate JSON key')
  scope.add(key)
}

function rejectDuplicateKeys(json: string): void {
  const scopes: Set<string>[] = []
  // Tokenize only after validating the syntax, so a quoted token followed by a colon is a key.
  for (const [token, colon] of json.matchAll(/"(?:[^"\\]|\\[\s\S])*"(\s*:)?|[{}]/g)) {
    if (token === '{') scopes.push(new Set())
    if (token === '}') scopes.pop()
    if (colon) addKey(scopes.at(-1)!, token.slice(0, -colon.length))
  }
}

export function parseUniqueJson(json: string): unknown {
  const value = parseJson(json)
  rejectDuplicateKeys(json)
  return value
}

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('Expected an object')
  if (Object.keys(value).some(key => !keys.includes(key))) invalid('Unknown profile key')
  return value as Record<string, unknown>
}

function validateSegments(path: string): void {
  if (/[\\:\x00-\x1f\x7f]/.test(path)) invalid('Expected a POSIX-relative path')
  if (path.split('/').some(part => !part || part === '.' || part === '..')) {
    invalid('Expected a POSIX-relative path')
  }
}

function pathValue(value: unknown, kind: 'root' | 'file' | 'glob'): string {
  if (typeof value !== 'string') invalid('Expected a path string')
  if (kind === 'root' && value === '.') return value
  validateSegments(value)
  // Double stars consume whole segments. Other stars consume characters within a segment.
  if (kind === 'glob') {
    if (value.split('/').some(part => part.includes('**') && part !== '**')) invalid('Invalid globstar')
  } else if (value.includes('*')) {
    invalid('Expected a literal path')
  }
  return value
}

function paths(value: unknown, kind: 'root' | 'glob', nonempty = false): string[] {
  if (!Array.isArray(value) || (nonempty && value.length === 0)) invalid('Expected a path array')
  return value.map(entry => pathValue(entry, kind))
}

function limit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    invalid('Expected a positive safe integer complexity limit')
  }
  return value
}

function complexity(value: unknown): NonNullable<HostProfile['complexity']> {
  const fields = record(value, ['debt', 'cyclomatic', 'cognitive'])
  return {
    debt: pathValue(fields.debt, 'file'),
    cyclomatic: limit(fields.cyclomatic),
    cognitive: limit(fields.cognitive),
  }
}

function whyComments(value: unknown): NonNullable<HostProfile['whyComments']> {
  const fields = record(value, ['debt', 'additionalRoots'])
  return { debt: pathValue(fields.debt, 'file'), additionalRoots: paths(fields.additionalRoots, 'root') }
}

export function parseHostProfile(json: string): HostProfile {
  const fields = record(parseUniqueJson(json), [
    'version', 'roots', 'include', 'exclude', 'corpusExclude', 'complexity', 'whyComments',
  ])
  if (fields.version !== 1) invalid('Unsupported host profile version')
  if (fields.complexity === undefined && fields.whyComments === undefined) invalid('No checks configured')
  const profile: HostProfile = {
    version: 1,
    roots: paths(fields.roots, 'root', true),
    include: paths(fields.include, 'glob', true),
    exclude: paths(fields.exclude, 'glob'),
    corpusExclude: paths(fields.corpusExclude, 'glob'),
  }
  if (fields.complexity !== undefined) profile.complexity = complexity(fields.complexity)
  if (fields.whyComments !== undefined) profile.whyComments = whyComments(fields.whyComments)
  return profile
}
