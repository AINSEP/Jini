import { describe, expect, it } from 'vitest'
import { parseCliArgs } from './cli.js'
import { parseHostProfile } from './profile.js'

const profile = {
  version: 1,
  roots: ['.'],
  include: ['src/**/*.ts'],
  exclude: ['src/generated/**'],
  corpusExclude: ['reports/**'],
  complexity: { debt: 'debt.json', cyclomatic: 10, cognitive: 8 },
}

describe('host profiles', () => {
  it('preserves independent host policies', () => {
    const other = {
      ...profile,
      exclude: ['src/fixtures/**'],
      complexity: { debt: 'limits.json', cyclomatic: 5, cognitive: 12 },
      whyComments: { debt: 'comments.json', additionalRoots: ['corpus'] },
    }
    expect(parseHostProfile(JSON.stringify(profile))).toEqual(profile)
    expect(parseHostProfile(JSON.stringify(other))).toEqual(other)
  })

  it.each([
    { version: 2 },
    { roots: [] },
    { include: [] },
    { roots: ['../escape'] },
    { exclude: ['/absolute/**'] },
    { include: ['src/**.ts'] },
    { unknown: true },
    { complexity: undefined },
    { complexity: { ...profile.complexity, cognitive: Number.MAX_SAFE_INTEGER + 1 } },
    { complexity: { ...profile.complexity, cyclomatic: 0 } },
    { whyComments: { debt: '../comments.json', additionalRoots: [] } },
    { whyComments: { debt: 'comments.json', additionalRoots: ['../sibling'] } },
  ])('rejects invalid fields %j', overrides => {
    expect(() => parseHostProfile(JSON.stringify({ ...profile, ...overrides }))).toThrow(TypeError)
  })

  it('rejects nested duplicate keys, including escaped spellings', () => {
    const duplicated = JSON.stringify(profile).replace('"cognitive":8', '"cognitive":8,"cogni\\u0074ive":9')
    expect(() => parseHostProfile(duplicated)).toThrow('Duplicate JSON key')
  })
})

describe('host check arguments', () => {
  const required = ['--root', '.', '--profile', 'host.json', '--base', 'base', '--head', 'head']

  it('defaults to all checks and text output', () => {
    expect(parseCliArgs(required)).toEqual({
      root: '.', profileFile: 'host.json', base: 'base', head: 'head', check: undefined, format: 'text',
    })
  })

  it('accepts an explicit check and JSON output', () => {
    expect(parseCliArgs([...required, '--check', 'why-comments', '--format', 'json'])).toEqual({
      root: '.', profileFile: 'host.json', base: 'base', head: 'head', check: 'why-comments', format: 'json',
    })
  })

  it.each([
    ['--root', 'other'],
    ['--unknown', 'value'],
    ['positional'],
    ['--format'],
    ['--format', 'xml'],
    ['--check', 'all'],
    ['--check', '--format', 'json'],
  ])('rejects invalid argument tail %j', (...tail) => {
    expect(() => parseCliArgs([...required, ...tail])).toThrow(TypeError)
  })

  it('requires all four input flags', () => {
    expect(() => parseCliArgs(required.slice(0, -2))).toThrow('Missing required flag')
  })
})
