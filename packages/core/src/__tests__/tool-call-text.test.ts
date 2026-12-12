import { describe, expect, it } from 'vitest';
import { batchDescriptorFor } from '../batch-tool-inputs.js';
import { inputSignature, toolCallText, toolFamilySentence, unknownToolSentence } from '../tool-call-text.js';

// Zod 4 strict discriminated union in both JSON Schema dialects used by hosts.
const section = { type: 'string', enum: ['favorites', 'recent', 'projects', 'documents', 'shared', 'archive', 'trash'] };
const position = { type: 'string', enum: ['before', 'after'] };
const arms = [
  {
    type: 'object', additionalProperties: false, required: ['kind', 'section', 'anchor', 'position'],
    properties: { kind: { type: 'string', const: 'section' }, section, anchor: section, position },
  },
  {
    type: 'object', additionalProperties: false, required: ['kind', 'item', 'section'],
    properties: { kind: { type: 'string', const: 'item' }, item: { type: 'string' }, section, anchor: { type: 'string' }, position },
  },
];
const expectedMove = '{kind: "section", section: enum, anchor: enum, position: "before"|"after"} | ' +
  '{kind: "item", item: string, section: enum, anchor?: string, position?: "before"|"after"}';

function expectSignature(inputSchema: unknown, expected: string) {
  const actual = inputSignature({ inputSchema });
  expect(actual).toBe(expected);
  expect(new TextEncoder().encode(actual).length).toBeLessThanOrEqual(300);
}

describe('inputSignature', () => {
  it.each(['anyOf', 'oneOf'])('renders both sidebar.move variants for %s', keyword => {
    expectSignature({ $schema: 'https://json-schema.org/draft/2020-12/schema', [keyword]: arms }, expectedMove);
  });

  it('prints const fields as JSON literals', () => {
    expectSignature({ type: 'object', required: ['kind', 'flag', 'count', 'value'], properties: {
      kind: { type: 'string', const: 'item' }, flag: { const: false }, count: { const: 0 }, value: { const: null },
    } }, 'kind: "item", flag: false, count: 0, value: null');
  });

  it('drops optional fields across all variants when UTF-8 bytes exceed the cap', () => {
    const [first, second] = arms;
    const properties = { ['é'.repeat(80)]: { type: 'string' }, ...first!.properties };
    expectSignature({ oneOf: [{ ...first, properties }, second] },
      '{kind: "section", section: enum, anchor: enum, position: "before"|"after"} | ' +
      '{kind: "item", item: string, section: enum}; optional fields: describe_tool');
  });

  it('defers to describe_tool when required variants exceed the cap', () => {
    const wide = 'é'.repeat(100);
    const first = arms[0]!;
    expectSignature({ anyOf: [{ ...first, required: [...first.required, wide],
      properties: { ...first.properties, [wide]: { type: 'string' } } }, arms[1]] }, 'call describe_tool for the arguments');
  });

  it('keeps the first required alias for top-level properties', () => {
    expectSignature({ type: 'object', properties: { title: { type: 'string' }, question: { type: 'string' } },
      anyOf: [{ required: ['question'] }, { required: ['title'] }] },
    'question: string, title?: string (other forms: describe_tool)');
  });

  it('does not present a partial signature for mixed alternatives', () => {
    expect(inputSignature({ inputSchema: { oneOf: [arms[0], { type: 'string' }] } })).toBeUndefined();
  });

  it('keeps single-call fields required after JSON serialization in either batch arm order', () => {
    const descriptor = batchDescriptorFor({
      descriptor: {
        id: 'page.navigate', description: 'Navigate to a page.',
        inputSchema: { type: 'object', properties: { pageId: { type: 'string' } }, required: ['pageId'] },
      },
      tool: { toolId: 'page.navigate' },
    });
    // JSON drops the in-memory metadata, so discovery must recover requirements from the schema.
    const inputSchema = JSON.parse(JSON.stringify(descriptor.inputSchema)) as { allOf: [{ anyOf: unknown[] }] };
    const expected = 'pageId: string, items?: array<object>';
    expect(inputSignature({ inputSchema })).toBe(expected);
    inputSchema.allOf[0].anyOf.reverse();
    expect(inputSignature({ inputSchema })).toBe(expected);
  });
});

describe('unknownToolSentence', () => {
  it('names the closest registered ids and where to search', () => {
    expect(unknownToolSentence({ toolId: 'content_reed', candidates: ['content_read.menu', 'content_read.page'] }))
      .toBe('There is no tool named "content_reed". Closest names: content_read.menu, content_read.page. Find tools with search_tools.');
  });

  it('leaves the closest-names part out when there are no candidates', () => {
    expect(unknownToolSentence({ toolId: 'zzz', candidates: [] })).toBe('There is no tool named "zzz". Find tools with search_tools.');
  });

  it('never says the call was denied or refused', () => {
    expect(unknownToolSentence({ toolId: 'x', candidates: ['y'] })).not.toMatch(/denied|refused|registered/);
  });
});

describe('toolFamilySentence', () => {
  it('says the id is a group and lists the members to call', () => {
    expect(toolFamilySentence({ familyId: 'fam', members: ['fam.a', 'fam.b'] }))
      .toBe('"fam" is a group of tools, not one tool. Call one of: fam.a, fam.b.');
  });

  it('never says the call was denied or refused', () => {
    expect(toolFamilySentence({ familyId: 'fam', members: ['fam.a'] })).not.toMatch(/denied|refused|registered/);
  });
});

describe('toolCallText', () => {
  it('prints the wire name of a directly callable tool', () => {
    expect(toolCallText({ toolId: 'content_read.menu' }, { wireName: 'tool_content_read_menu_0a1b2c3d' })).toBe('tool_content_read_menu_0a1b2c3d');
  });

  it('prints the wire name with the arguments only when the caller passes them', () => {
    expect(toolCallText({ toolId: 'x' }, { wireName: 'x', input: { id: 'a' } })).toBe('x({"id":"a"})');
    expect(toolCallText({ toolId: 'x' }, { wireName: 'x', input: {} })).toBe('x({})');
  });

  it('prints the gateway form with the registry id and an empty input when there is no wire name', () => {
    expect(toolCallText({ toolId: 'third_tool' })).toBe('execute_delegated_tool({"toolId":"third_tool","input":{}})');
  });

  it('uses the read-only gateway for a read-only tool', () => {
    expect(toolCallText({ toolId: 'third_tool' }, { readOnly: true, input: { a: 1 } }))
      .toBe('execute_readonly_delegated_tool({"toolId":"third_tool","input":{"a":1}})');
  });

  it('never puts the wire name in the gateway form: the gateway takes the registry id', () => {
    expect(toolCallText({ toolId: 'content_read.menu' })).toContain('"toolId":"content_read.menu"');
  });
});
