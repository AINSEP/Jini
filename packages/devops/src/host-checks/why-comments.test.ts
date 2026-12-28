import { describe, expect, it } from 'vitest'
import { compareWhyComments, findLostBlocks, parseWhyCommentsDebt, parseWhyCommentsDiff, type RemovedFile } from './why-comments.js'

const comment = 'Keep this handle alive while the writer is active'
const files: RemovedFile[] = [{ oldPath: 'src/main.ts', oldSource: '// ' + comment, ranges: [[1, 1]] }]
const input = { files, addedTexts: [], currentTexts: [] }

describe('why-comments ratchet fixtures', () => {
  it('agrees with the existing script on a removed comment and stable identity', async () => {
    const script = '../../../../scripts/check-why-comments-lib.mjs'
    const legacy = await import(script)
    const lost = findLostBlocks(input)
    expect(lost).toEqual(legacy.findLostBlocks(input))
    expect(lost).toEqual([{
      id: 'bcc5084e674f', normalized: comment.toLowerCase(),
      file: 'src/main.ts', startLine: 1, endLine: 1,
    }])
  })

  it('finds a rewrapped block in an allowed file', () => {
    expect(findLostBlocks({
      ...input,
      currentTexts: [{ path: 'other.ts', text: '/* Keep this handle alive\n * while the writer is active */' }],
    })).toEqual([])
  })

  it('recognizes a surviving edited comment using the legacy containment rule', () => {
    expect(findLostBlocks({
      ...input,
      currentTexts: [{ path: 'src/main.ts', own: true, text: '// Keep this handle alive while the writer is running' }],
    })).toEqual([])
  })

  it('matches surviving additions before applying debt', () => {
    expect(findLostBlocks({ ...input, addedTexts: [comment] })).toEqual([])
  })

  it('reports removals and rejects debt growth even when head allows the removal', () => {
    const lost = findLostBlocks(input)
    const id = lost[0]!.id
    const head = parseWhyCommentsDebt(JSON.stringify({ version: 1, allow: [{ id, reason: 'Writer removed' }] }))
    expect(compareWhyComments(new Map(), new Map(), 'debt.json', lost)).toEqual([
      { check: 'why-comments', path: 'src/main.ts', line: 1, id, reason: 'removed' },
    ])
    expect(compareWhyComments(new Map(), head, 'debt.json', lost)).toEqual([
      { check: 'why-comments', path: 'debt.json', line: 1, id, reason: 'debt-growth' },
    ])
    expect(compareWhyComments(head, head, 'debt.json', lost)).toEqual([])
  })

  it.each([
    '{"allow":[]}',
    '{"version":2,"allow":[]}',
    '{"version":1,"allow":[{"id":"deadbeefabcd","reason":" "}]}',
    '{"version":1,"allow":[{"id":"unknown","reason":"Removed writer"}]}',
    '{"version":1,"allow":[{"id":"deadbeefabcd","reason":"A"},{"id":"deadbeefabcd","reason":"B"}]}',
    '{"version":1,"allow":[],"allow":[]}',
  ])('rejects malformed debt %s', json => {
    expect(() => parseWhyCommentsDebt(json)).toThrow(TypeError)
  })
})

it('parses a zero-context diff into the inputs of findLostBlocks', () => {
  const diffText = [
    'diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -3,2 +3 @@', '-old', '-old', '+++ kept as content',
    'diff --git a/src/new.ts b/src/new.ts', '--- /dev/null', '+++ b/src/new.ts', '@@ -0,0 +1 @@', '+added',
  ].join('\n');
  expect(parseWhyCommentsDiff({ diffText })).toEqual({
    files: [{ oldPath: 'src/a.ts', ranges: [[3, 4]] }], addedTexts: ['++ kept as content', 'added'],
  });
});
