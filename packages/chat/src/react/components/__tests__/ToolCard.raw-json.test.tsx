import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ToolCard } from '../ToolCard.js';

const collapsed = (content: string, input: unknown = {}) => render(
  <ToolCard use={{ kind: 'tool_use', id: 't1', name: 'mcp__jini__execute_delegated_tool', input }}
    result={{ kind: 'tool_result', toolUseId: 't1', content, isError: true }} runStreaming={false} runSucceeded />,
).container;

describe('a collapsed failed tool row', () => {
  it('shows the message of a JSON error, not the JSON', () => {
    const container = collapsed(JSON.stringify({ error: { code: 'BAD', message: 'The date is in the past.' } }));
    expect(container.querySelector('.op-output')?.textContent).toBe('The date is in the past.');
  });

  it('says only that it failed when the JSON carries no message', () => {
    expect(collapsed('{"code":"BAD"}').querySelector('.op-output')?.textContent).toBe('Error');
  });

  it('does not put a JSON argument string in the row head', () => {
    expect(collapsed('nope', '{"broken":').querySelector('.jini-op-target')).toBeNull();
  });
});
