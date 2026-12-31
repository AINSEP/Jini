import { loadOptionalPeer } from '@jini-ai/core/optional-peer'
import type { CheckId, CheckResult, Finding } from './profile.js'

const requiredFlags = ['--root', '--profile', '--base', '--head'] as const
const flags = Object.freeze([...requiredFlags, '--check', '--format']) as readonly string[]

// Keep diagnostic text tied to the CLI's finite code vocabulary.
const failureMessages = {
  usage: 'host checks: usage\n',
  profile: 'host checks: profile\n',
  source: 'host checks: source\n',
  analyzer: 'host checks: analyzer\n',
} satisfies Record<Extract<CheckResult, { exit: 2 }>['error'], string>

const findingLabels = {
  new: 'new',
  worse: 'worse',
  stale: 'stale',
  improved: 'improved',
  removed: 'removed',
  'debt-growth': 'debt-growth',
} satisfies Record<Finding['reason'], string>

function readFlags(argv: readonly string[]): Map<string, string> {
  const values = new Map<string, string>()
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index]!
    const value = argv[index + 1]
    // Refuse flag-looking values so a missing argument cannot consume the next option.
    if (!flags.includes(flag) || values.has(flag) || !value || value.startsWith('--')) {
      throw new TypeError('Invalid host check arguments')
    }
    values.set(flag, value)
  }
  return values
}

function checkId(value: string | undefined): CheckId | undefined {
  if (value === undefined || value === 'complexity' || value === 'why-comments') return value
  throw new TypeError('Unknown check')
}

function outputFormat(value: string | undefined): 'text' | 'json' {
  if (value === undefined || value === 'text') return 'text'
  if (value === 'json') return value
  throw new TypeError('Unknown output format')
}

export function parseCliArgs(argv: readonly string[]) {
  const values = readFlags(argv)
  if (requiredFlags.some(flag => !values.has(flag))) throw new TypeError('Missing required flag')
  return {
    root: values.get('--root')!,
    profileFile: values.get('--profile')!,
    base: values.get('--base')!,
    head: values.get('--head')!,
    check: checkId(values.get('--check')),
    format: outputFormat(values.get('--format')),
  }
}

export async function runHostCheckCli(argv: readonly string[]): Promise<number> {
  if (argv[0] === 'duplicate-tools') {
    const { duplicateToolsUsage, runDuplicateToolsCli } = await import('./duplicate-tools-cli.js')
    if (argv[1] !== '--help') return runDuplicateToolsCli(argv.slice(1))
    process.stdout.write(duplicateToolsUsage)
    return 0
  }
  switch (argv.join(' ')) {
    case 'ci-workflow':
      await loadOptionalPeer({ feature: 'CI workflow inspection', dependency: 'yaml', load: () => import('yaml') })
      return (await import('../ci-workflow/repository.js')).runCiWorkflowCli(process.cwd())
    case 'ci-workflow --help':
      process.stdout.write('Usage: jini-host-checks ci-workflow (run from the repository root)\n')
      return 0
  }
  return runProfileCli(argv)
}

async function runProfileCli(argv: readonly string[]): Promise<number> {
  const { readFile } = await import('node:fs/promises')
  const { canonicalRoot } = await import('./source.js')
  const { parseHostProfile, runHostChecks } = await import('./index.js')
  let format = argv.includes('--format') && argv[argv.indexOf('--format') + 1] === 'json' ? 'json' : 'text'
  let result: import('./profile.js').CheckResult = { version: 1, exit: 2, error: 'usage' }
  try {
    const options = parseCliArgs(argv)
    format = options.format
    result = { version: 1, exit: 2, error: 'profile' }
    const profile = parseHostProfile(await readFile(canonicalRoot(options.profileFile), 'utf8'))
    const selection = options.check === undefined ? {} : { check: options.check }
    result = await runHostChecks({ root: options.root, base: options.base, head: options.head, profile, ...selection })
  } catch {
    // The current error result reflects the processing stage that failed.
  }
  writeResult(result, format)
  return result.exit
}

function writeResult(result: CheckResult, format: string): void {
  if (format === 'json') process.stdout.write(JSON.stringify(result) + '\n')
  if (result.exit === 2) {
    process.stderr.write(failureMessages[result.error])
  } else if (format === 'text') {
    for (const entry of result.findings) {
      process.stdout.write(`[${entry.check}] ${entry.path}:${entry.line} ${findingLabels[entry.reason]} ${entry.id}\n`)
    }
    if (result.exit === 0) process.stdout.write('host checks: ok\n')
  }
}
