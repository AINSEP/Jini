import { describe, expect, it } from 'vitest';
import { arg, checkToolDescription, defineTool, type AgentToolDefinition, type ToolDescriptor } from '../index.js';

const sections = [
  'Read one saved note.',
  'Use when: The user wants the contents of a known note.',
  "Don't use when: The note ID is unknown. Use list_notes first.",
  'Arguments: Get the note ID from list_notes.',
  'Returns: The note body and its current version.',
  'Side effects: Reads the note and leaves it unchanged.',
  'Fails when: The note no longer exists.',
];
const description = sections.join('\n');

describe('defineTool', () => {
  it('returns the same catalog object and keeps approval copy distinct', () => {
    const draft = {
      name: 'read_note',
      purpose: 'Read the contents of a saved note.',
      description,
      metadata: { summary: 'This will read one note.' },
      authorization: { permission: 'notes.read' },
      sideEffects: 'none',
    } satisfies AgentToolDefinition;
    expect(defineTool(draft)).toBe(draft);
  });

  it('accepts 160 Unicode characters on a native descriptor and rejects 161', () => {
    const descriptor = { id: 'read_note', purpose: '📄'.repeat(160), description } satisfies ToolDescriptor;
    expect(defineTool(descriptor)).toBe(descriptor);
    expect(() => defineTool({ ...descriptor, purpose: descriptor.purpose + 'x' }))
      .toThrow('Tool "read_note": purpose exceeds 160 characters');
  });

  it('reports a blank purpose and each missing or empty section', () => {
    expect(checkToolDescription({ purpose: ' ', description: 'Read a note.\nReturns:' })).toEqual([
      'missing purpose',
      'missing or empty "Use when" section',
      'missing or empty "Don\'t use when" section',
      'missing or empty "Arguments" section',
      'missing or empty "Returns" section',
      'missing or empty "Side effects" section',
      'missing or empty "Fails when" section',
    ]);
  });

  it('rejects reordered sections and duplicate headings', () => {
    const purpose = 'Read a note.';
    const reordered = [...sections.slice(0, 3), sections[4], sections[3], ...sections.slice(5)].join('\r\n');
    expect(checkToolDescription({ purpose, description: reordered })).toEqual([
      'sections must occur once, in order: Use when, Don\'t use when, Arguments, Returns, Side effects, Fails when',
    ]);
    expect(() => defineTool({ id: 'read_note', purpose, description: `${description}\n${sections[6]}` }))
      .toThrow('sections must occur once, in order');
  });
});

describe('arg', () => {
  it('emits described JSON Schema, including nested requirements and numeric constraints', () => {
    const label = arg.string({ description: 'Display label.' }, { minLength: 1 });
    const inputSchema = arg.object({ description: 'Note input.', properties: {
      label,
      count: arg.number({ description: 'Page size.' }, { integer: true, minimum: 1, maximum: 20 }),
      includeArchived: arg.optional(arg.boolean({ description: 'Include archived notes.' })),
      options: arg.object({ description: 'View options.', properties: {
        tags: arg.optional(arg.array({
          description: 'Tag filters.',
          items: arg.enum({ description: 'Tag to match.', values: ['draft', 'final'] }),
        }, { uniqueItems: true })),
      } }),
    } });
    expect(inputSchema).toEqual({
      type: 'object', description: 'Note input.', additionalProperties: false,
      required: ['label', 'count', 'options'],
      properties: {
        label: { type: 'string', description: 'Display label.', minLength: 1 },
        count: { type: 'integer', description: 'Page size.', minimum: 1, maximum: 20 },
        includeArchived: { type: 'boolean', description: 'Include archived notes.' },
        options: { type: 'object', description: 'View options.', additionalProperties: false, required: [], properties: {
          tags: { type: 'array', description: 'Tag filters.', uniqueItems: true,
            items: { type: 'string', enum: ['draft', 'final'], description: 'Tag to match.' } },
        } },
      },
    });
    expect(arg.object({ description: 'Optional label.', properties: { label: arg.optional(label) } }).required).toEqual([]);
    expect(arg.object({ description: 'Required label.', properties: { label } }).required).toEqual(['label']);
  });

  it('rejects an empty argument description', () => {
    expect(() => arg.number({ description: '  ' })).toThrow('Tool argument description must not be empty');
  });
});
