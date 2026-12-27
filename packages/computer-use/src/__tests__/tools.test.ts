import { expect, it } from 'vitest';
import { z } from 'zod';
import { computerMcpTools, computerTools } from '../tools.js';

it('projects the built-in description, schema and read flag by default', () => {
  expect(computerMcpTools()).toContainEqual({
    name: 'computer_click',
    description: computerTools.click.description,
    inputSchema: z.toJSONSchema(computerTools.click.input),
    annotations: { readOnlyHint: false },
  });
});

it('uses host descriptions while retaining the built-in operations, schemas and read flags', () => {
  const description = 'Click an eligible control in the active session.';
  const hostTools = {
    ...computerTools,
    click: { name: 'host_click', description, input: z.object({}), read: true },
    extra: computerTools.click,
  };
  const expected = computerMcpTools().map((tool) =>
    tool.name === 'computer_click' ? { ...tool, description } : tool);

  expect(computerMcpTools(hostTools)).toEqual(expected);
});
