import { describe, expect, it } from 'vitest';
import { inspectToolDescriptions, toolDescriptionGrowth } from '../check-tool-descriptions.js';

const file = 'packages/notes/src/agent-tools.ts';
const description = [
  'Read one saved note.',
  'Use when: The user wants the note body.',
  "Don't use when: The ID is unknown. Use list_notes.",
  'Arguments: Use a saved ID.',
  'Returns: The note body.',
  'Side effects: Reads the note.',
  'Fails when: The note is missing.',
].join('\n');

describe('tool description guard', () => {
  it('identifies both catalog entries and inline registry descriptors', () => {
    const source = `
      const tool = { name: 'read_note', description: ${JSON.stringify(description)},
        metadata: { summary: 'Approval copy' }, authorization: { permission: 'notes.read' }, sideEffects: 'none' };
      registry.register({
        'descriptor': { id: 'list_notes', purpose: 'List notes.', description: 'Old copy.' },
        handler() { return list(); }, policy: readPolicy,
      });
    `;
    expect(inspectToolDescriptions({ file, source })).toEqual([
      ['read_note', ['missing purpose']],
      ['list_notes', [
        'missing or empty "Use when" section', 'missing or empty "Don\'t use when" section',
        'missing or empty "Arguments" section', 'missing or empty "Returns" section',
        'missing or empty "Side effects" section', 'missing or empty "Fails when" section',
      ]],
    ]);
  });

  it('accepts a complete declaration and checks computed copy through defineTool', () => {
    const source = `
      const a = { name: 'read_note', authorization: { permission: 'notes.read' },
        sideEffects: 'none', purpose: 'Read a note.', description: ${JSON.stringify(description)} };
      const b = defineTool({ id: 'list_notes', purpose, description: getCopy() });
      const unrelated = { id: 'page', description: 'Some text' };
    `;
    expect(inspectToolDescriptions({ file, source })).toEqual([]);
  });

  it('reports new IDs and duplicate findings even when another tool is fixed', () => {
    const ceiling = { [file]: [['read_note', ['missing purpose']], ['remove_note', ['missing purpose']]] } as const;
    const current = { [file]: [
      ['read_note', ['missing purpose']], ['read_note', ['missing purpose']], ['write_note', ['missing purpose']],
    ] } as const;
    expect(toolDescriptionGrowth({ current, ceiling })).toEqual([
      { rule: 'tool-description', file, reason: 'read_note: missing purpose (1 beyond baseline)' },
      { rule: 'tool-description', file, reason: 'write_note: missing purpose (1 beyond baseline)' },
    ]);
  });
});
