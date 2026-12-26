import { describe, expect, it } from 'vitest';
import { CHAT_PANE_STYLES } from '../styles.js';

describe('CHAT_PANE_STYLES - tool and to-do cards', () => {
  it('separates reply text from the tool cards around it', () => {
    expect(CHAT_PANE_STYLES).toContain('.jini-message-assistant > :is(.jini-message-tools, .jini-tool-group) + *,');
  });

  it('lets the to-do toggle fill the head without a browser button face', () => {
    const rule = /\.jini-chat-pane \.jini-op-todo-toggle\s*\{([^}]*)\}/.exec(CHAT_PANE_STYLES)?.[1] ?? '';
    expect(rule).toMatch(/flex:\s*1;/);
    expect(rule).toMatch(/background:\s*none/);
  });

  it('starts the composer at one line on a narrow screen', () => {
    expect(CHAT_PANE_STYLES).toContain('.jini-chat-pane .jini-composer-input { min-height: 44px; max-height: 40vh; field-sizing: content; }');
  });

  it('colours only the failure on a collapsed turn, not its whole summary line', () => {
    expect(CHAT_PANE_STYLES).toContain('.jini-chat-pane .jini-tool-group__failed,');
    expect(CHAT_PANE_STYLES).not.toContain('[data-failed="true"] .jini-tool-group__toggle');
  });
});
