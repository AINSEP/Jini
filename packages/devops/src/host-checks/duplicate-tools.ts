/**
 * Fails an app's CI when it defines its own command for something Jini already ships. Names are compared
 * after dropping a plugin namespace and treating `.`, `-` and `_` alike, so `sheet.format`, `sheet_format`
 * and `p_office__sheet_format` are one command.
 */
import { shippedToolIds } from './shipped-tools.generated.js'

export { shippedToolIds }

export type DeclaredTool = { id?: string | undefined; name?: string | undefined }
export type AllowedDuplicate = { id: string; reason: string }
export type DuplicateReport = {
  /** Every app command that repeats a shipped one. */
  duplicates: { declared: string; shipped: string[] }[]
  /** Allowlist entries that no longer match a duplicate, or lack a reason. */
  problems: string[]
}

const normalize = (value: string) => value.toLowerCase().replace(/^p_[a-z0-9_]+?__/u, '').replace(/[.\-]/gu, '_')

function shippedByName(shipped: readonly string[]) {
  const names = new Map<string, string[]>()
  for (const id of shipped) names.set(normalize(id), [...names.get(normalize(id)) ?? [], id])
  return names
}

function reasonProblems(allow: readonly AllowedDuplicate[]) {
  return allow.filter(entry => !entry.reason?.trim()).map(entry => `Allowlist entry "${entry.id}" needs a reason.`)
}

export function findDuplicateTools(
  { declared }: { declared: readonly DeclaredTool[] },
  { allow = [], shipped = shippedToolIds }: { allow?: readonly AllowedDuplicate[]; shipped?: readonly string[] } = {},
): DuplicateReport {
  const names = shippedByName(shipped)
  const allowed = new Set(allow.filter(entry => entry.reason?.trim()).map(entry => normalize(entry.id)))
  const used = new Set<string>()
  const duplicates = declared.flatMap(tool => {
    const label = tool.id ?? tool.name
    if (!label) return []
    const keys = [tool.id, tool.name].flatMap(value => value ? [normalize(value)] : [])
    const key = keys.find(candidate => names.has(candidate))
    if (!key) return []
    if (allowed.has(key)) {
      used.add(key)
      return []
    }
    return [{ declared: label, shipped: names.get(key)! }]
  })
  const stale = allow.filter(entry => entry.reason?.trim() && !used.has(normalize(entry.id)))
    .map(entry => `Allowlist entry "${entry.id}" matches no duplicate. Remove it.`)
  return { duplicates, problems: [...reasonProblems(allow), ...stale] }
}

/** The declarations in a JSON file: a list of ids or `{ id, name }`, or a plugin's `{ tools: [...] }` manifest. */
export function parseDeclaredTools(json: string): DeclaredTool[] {
  const value: unknown = JSON.parse(json)
  const list = Array.isArray(value) ? value : (value as { tools?: unknown } | null)?.tools
  if (!Array.isArray(list)) throw new TypeError('Expected a list of tools, or an object with a "tools" list')
  return list.map(entry => {
    if (typeof entry === 'string') return { id: entry }
    const { id, name } = (entry ?? {}) as DeclaredTool
    if (typeof id !== 'string' && typeof name !== 'string') throw new TypeError('Every tool needs an id or a name')
    return { id, name }
  })
}

export function parseAllowedDuplicates(json: string): AllowedDuplicate[] {
  const value: unknown = JSON.parse(json)
  if (!Array.isArray(value) || !value.every(entry => typeof entry?.id === 'string')) {
    throw new TypeError('The allowlist is a list of { "id", "reason" } entries')
  }
  return value as AllowedDuplicate[]
}
