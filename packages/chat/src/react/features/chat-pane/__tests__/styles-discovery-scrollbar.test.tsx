import { createRef } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ComposerDiscoveryMenu, ComposerSlashMenu } from '../../../components/ComposerDiscovery.js';
import { CHAT_PANE_STYLES } from '../styles.js';

afterEach(cleanup);

const item = {
  id: 'skill', label: 'Design skill',
  description: 'A long description that expands in the row when hovered. '.repeat(12),
};
const t = (key: string) => key;

describe('discovery popover scrollbar stability (JB21)', () => {
  it.each(['menu', 'listbox'] as const)(
    'reserves scrollbar width in the %s before a hovered description overflows', (role) => {
      const { container } = render(
        <div className="jini-chat-pane">
          <style>{CHAT_PANE_STYLES}</style>
          <ComposerDiscoveryMenu
            groups={[{ id: 'skills', label: 'Skills', items: [item] }]}
            open disabled={false} attachmentInputRef={createRef()}
            onToggle={() => {}} onClose={() => {}} onSelect={() => {}}
            onAttachmentChange={() => {}} t={t}
          />
          <ComposerSlashMenu
            matches={[{ groupId: 'skills', groupLabel: 'Skills', item }]}
            activeIndex={0} onSelect={() => {}} t={t}
          />
        </div>,
      );
      const popover = screen.getByRole(role);
      const rules = Array.from(container.querySelector('style')!.sheet!.cssRules) as CSSStyleRule[];
      const scrollRule = rules.find(rule =>
        rule.style?.getPropertyValue('overflow-y') === 'auto' && popover.matches(rule.selectorText),
      )!;

      expect(popover.querySelector('.jini-composer-discovery-description')!.textContent).toBe(item.description);
      // jsdom has no scrollbar layout. Check the browser-facing rule on both real menus:
      // auto scrolling alone gains a classic scrollbar only after the description expands.
      expect(scrollRule.style.getPropertyValue('scrollbar-gutter')).toBe('stable');
    },
  );
});
