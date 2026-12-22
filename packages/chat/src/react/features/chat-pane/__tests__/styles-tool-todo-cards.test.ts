import { describe, expect, it } from 'vitest';
import { CHAT_PANE_STYLES } from '../styles.js';

describe('CHAT_PANE_STYLES - tool and to-do cards', () => {
  it('separates reply text from the tool cards around it', () => {
    expect(CHAT_PANE_STYLES).toContain('.jini-message-assistant > :is(.jini-message-tools, .jini-tool-group) + *,');
  });
});
