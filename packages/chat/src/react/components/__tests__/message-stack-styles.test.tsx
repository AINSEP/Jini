import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { Markdown } from '../Markdown.js';
import { CHAT_PANE_STYLES } from '../../features/chat-pane/styles.js';

const referenceStyles = readFileSync(resolve(__dirname, '../../styles/reference.css'), 'utf8');

it.each([
  ['default pane', CHAT_PANE_STYLES],
  ['reference stylesheet', referenceStyles],
])('spaces Markdown blocks and adjacent extension cards in the %s', (_name, css) => {
  const { container } = render(
    <>
      <style>{css}</style>
      <div className="jini-message-assistant">
        <div className="jini-message-content">
          <Markdown>{'Intro\n\n| Plan | Price |\n| --- | --- |\n| Basic | 10 |'}</Markdown>
        </div>
        <div className="jini-message-extension">First card</div>
        <div className="jini-message-extension">Second card</div>
        <div className="jini-message-ext-events">
          <div className="jini-message-extension">Fallback first card</div>
          <div className="jini-message-extension">Fallback second card</div>
        </div>
      </div>
    </>,
  );
  const stack = container.querySelector('.jini-message-content')!;
  expect(Array.from(stack.children, element => element.tagName)).toEqual(['P', 'DIV']);
  expect(stack.querySelector('table')).toHaveTextContent('Basic');
  expect(getComputedStyle(stack).display).toBe('flex');
  expect(getComputedStyle(stack).gap).toBe('var(--jini-chat-message-block-gap, 0.75rem)');
  const spaced = container.querySelectorAll(
    '.jini-message-assistant > .jini-message-extension, .jini-message-ext-events, .jini-message-ext-events > :nth-child(2)',
  );
  expect(spaced).toHaveLength(4);
  for (const card of spaced) {
    expect(getComputedStyle(card).marginBlockStart).toBe('var(--jini-chat-extension-card-gap, 0.75rem)');
  }
});
