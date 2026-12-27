import { readFile } from 'node:fs/promises'
import { findDuplicateTools, parseAllowedDuplicates, parseDeclaredTools, type DeclaredTool } from './duplicate-tools.js'

export const duplicateToolsUsage = 'Usage: jini-host-checks duplicate-tools --declarations <file.json> [--declarations <more.json>] [--allow <file.json>]\n'

function readArgs(argv: readonly string[]) {
  const declarations: string[] = []
  let allow: string | undefined
  for (let index = 0; index < argv.length; index += 2) {
    const value = argv[index + 1]
    if (!value || value.startsWith('--')) throw new TypeError(duplicateToolsUsage)
    if (argv[index] === '--declarations') declarations.push(value)
    else if (argv[index] === '--allow' && allow === undefined) allow = value
    else throw new TypeError(duplicateToolsUsage)
  }
  if (!declarations.length) throw new TypeError(duplicateToolsUsage)
  return { declarations, allow }
}

/** Exit 0 when clean, 1 with every duplicate listed, 2 when the input cannot be read. */
export async function runDuplicateToolsCli(argv: readonly string[]): Promise<number> {
  let declared: DeclaredTool[]
  let report: ReturnType<typeof findDuplicateTools>
  try {
    const { declarations, allow } = readArgs(argv)
    declared = (await Promise.all(declarations.map(async file => parseDeclaredTools(await readFile(file, 'utf8'))))).flat()
    report = findDuplicateTools({ declared }, { allow: allow ? parseAllowedDuplicates(await readFile(allow, 'utf8')) : [] })
  } catch (error) {
    if (!(error instanceof Error)) throw error
    // The cause can quote file contents or paths, so only the fixed advice is printed.
    process.stderr.write('host checks: duplicate-tools: could not read the input. Check that each file exists and holds a JSON list of tools.\n'
      + duplicateToolsUsage)
    return 2
  }
  for (const { declared: tool, shipped } of report.duplicates) {
    process.stdout.write(`[duplicate-tools] ${tool} is already shipped by Jini as ${shipped.join(', ')}. Use Jini's command, or allow it with a reason.\n`)
  }
  for (const problem of report.problems) process.stdout.write(`[duplicate-tools] ${problem}\n`)
  if (report.duplicates.length || report.problems.length) return 1
  process.stdout.write(`host checks: ok (${declared.length} declared commands)\n`)
  return 0
}
