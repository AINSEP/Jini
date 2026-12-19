import type { CheckId } from './profile.js'

const requiredFlags = ['--root', '--profile', '--base', '--head'] as const
const flags = new Set<string>([...requiredFlags, '--check', '--format'])

function readFlags(argv: readonly string[]): Map<string, string> {
  const values = new Map<string, string>()
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index]!
    const value = argv[index + 1]
    // Refuse flag-looking values so a missing argument cannot consume the next option.
    if (!flags.has(flag) || values.has(flag) || !value || value.startsWith('--')) {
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
