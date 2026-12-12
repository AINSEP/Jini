// Match the strict Zod 4 schema used by the MCP host, including its long section enum.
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

export const moveDescriptor = {
  id: 'sidebar.move', source: 'sidebar', description: 'Move a sidebar entry.',
  inputSchema: { $schema: 'https://json-schema.org/draft/2020-12/schema', oneOf: arms },
};
export const moveSignature = '{kind: "section", section: enum, anchor: enum, position: "before"|"after"} | ' +
  '{kind: "item", item: string, section: enum, anchor?: string, position?: "before"|"after"}';
