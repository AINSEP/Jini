import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runHostCheckCli } from './cli.js'
import { findDuplicateTools, parseDeclaredTools, shippedToolIds } from './duplicate-tools.js'

const shipped = ['sheet.format', 'sheet_format', 'deck.create', 'calendar_create_event']

describe('findDuplicateTools', () => {
  it('reports every duplicate across separators and plugin namespaces', () => {
    const report = findDuplicateTools({ declared: [
      { id: 'p_my_app__sheet_format' }, { id: 'deck-create' }, { id: 'x1', name: 'calendar.create_event' }, { id: 'invoice.send' },
    ] }, { shipped })
    expect(report.duplicates).toEqual([
      { declared: 'p_my_app__sheet_format', shipped: ['sheet.format', 'sheet_format'] },
      { declared: 'deck-create', shipped: ['deck.create'] },
      { declared: 'x1', shipped: ['calendar_create_event'] },
    ])
    expect(report.problems).toEqual([])
  })

  it('needs a reason for each allowance and rejects allowances that match nothing', () => {
    const report = findDuplicateTools({ declared: [{ id: 'deck.create' }, { id: 'sheet.format' }] }, { shipped, allow: [
      { id: 'deck.create', reason: 'Adds the app template.' }, { id: 'sheet.format', reason: ' ' }, { id: 'sheet.gone', reason: 'old' },
    ] })
    expect(report.duplicates.map(entry => entry.declared)).toEqual(['sheet.format'])
    expect(report.problems).toEqual(['Allowlist entry "sheet.format" needs a reason.',
      'Allowlist entry "sheet.gone" matches no duplicate. Remove it.'])
  })

  it('knows the commands Jini ships, including the editor commands', () => {
    for (const id of ['sheet.format', 'sheet_format', 'deck.replace_text', 'doc_page', 'routines.create']) {
      expect(shippedToolIds).toContain(id)
    }
  })

  it('reads ids, objects and plugin manifests, and refuses a nameless tool', () => {
    expect(parseDeclaredTools('["a.b", {"name":"c"}]')).toEqual([{ id: 'a.b' }, { id: undefined, name: 'c' }])
    expect(parseDeclaredTools('{"tools":[{"name":"d_e"}]}')).toEqual([{ id: undefined, name: 'd_e' }])
    expect(() => parseDeclaredTools('[{}]')).toThrow('needs an id or a name')
    expect(() => parseDeclaredTools('{}')).toThrow('list of tools')
  })
})

describe('jini-host-checks duplicate-tools', () => {
  let directory: string | undefined
  afterEach(async () => {
    vi.restoreAllMocks()
    if (directory) await rm(directory, { recursive: true })
  })

  async function run(declared: unknown, allow?: unknown) {
    directory = await mkdtemp(join(tmpdir(), 'duplicate-tools-'))
    const declarations = join(directory, 'tools.json')
    await writeFile(declarations, JSON.stringify(declared))
    const args = ['duplicate-tools', '--declarations', declarations]
    if (allow) {
      await writeFile(join(directory, 'allow.json'), JSON.stringify(allow))
      args.push('--allow', join(directory, 'allow.json'))
    }
    let out = ''
    vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { out += chunk; return true })
    vi.spyOn(process.stderr, 'write').mockImplementation(chunk => { out += chunk; return true })
    const code = await runHostCheckCli(args)
    return { code, out }
  }

  it('fails with one line per duplicate', async () => {
    const { code, out } = await run(['sheet.format', 'deck.create'])
    expect(code).toBe(1)
    expect(out.match(/already shipped by Jini/gu)).toHaveLength(2)
  })

  it('passes when every duplicate is allowed with a reason', async () => {
    const { code, out } = await run(['sheet.format', 'invoice.send'], [{ id: 'sheet.format', reason: 'Writes to the app ledger.' }])
    expect(code).toBe(0)
    expect(out).toContain('ok (2 declared commands)')
  })

  it('reports unreadable input apart from findings', async () => {
    const { code, out } = await run({ nothing: true })
    expect(code).toBe(2)
    expect(out).toContain('list of tools')
  })
})
