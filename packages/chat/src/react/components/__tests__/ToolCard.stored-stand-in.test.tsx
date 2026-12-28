import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ToolCard } from '../ToolCard.js';
import { persistedToolInput } from '../../../core/persisted-events.js';

it('opens a delegated call whose stored input was replaced to show how it began', () => {
  const input = persistedToolInput({ toolId: 'content_post_update', input: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, 'word '.repeat(900)])) });
  render(<ToolCard use={{ kind: 'tool_use', id: 'c', name: 'mcp__jini__execute_delegated_tool', input }} />);
  fireEvent.click(screen.getByRole('button', { name: /Content Post Update/ }));
  expect(document.querySelector('.jini-op-input')?.textContent).toMatch(/^Too large to keep in full \(\d+ characters\)\. It begins:/);
});
