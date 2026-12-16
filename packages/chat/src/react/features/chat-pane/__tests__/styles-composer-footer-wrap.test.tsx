import { cleanup, render, renderHook, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Composer } from '../../../components/Composer.js';
import { useComposer } from '../../../hooks/useComposer.js';
import { CHAT_PANE_STYLES } from '../styles.js';

afterEach(cleanup);

const reference = readFileSync(path.resolve(__dirname, '../../../styles/reference.css'), 'utf8');

// Owner report, 2026-10-29: a picked-folder chip in the footer's leading slot squeezed the model
// picker under the send button at dock width. Owner, 2026-10-30 and 2026-12-14: the footer stays on
// one line, so the model label truncates and the row never wraps. jsdom cannot lay out flex, so the
// declarations that order the give-way (leading slot first, then the model label, then the effort
// label) are the observable; real-browser geometry is in
// examples/reference-web/e2e/composer-hit-targets.test.mjs.
describe('composer footer with a leading chip', () => {
  function renderFooter() {
    const { result } = renderHook(() => useComposer());
    render(
      <div className="jini-chat-pane">
        <style>{CHAT_PANE_STYLES}</style>
        <Composer
          composer={result.current}
          onSend={() => {}}
          slots={{
            footerLeadingAccessory: <span>Additional Assets</span>,
            footerAccessories: <div className="jini-runtime-picker"><button type="button" className="jini-runtime-dropup-trigger">6.1 Sol</button></div>,
          }}
        />
      </div>,
    );
    return {
      footer: screen.getByText('Additional Assets').closest('.jini-composer-footer')!,
      leading: screen.getByText('Additional Assets').closest('.jini-composer-footer-leading')!,
      accessories: screen.getByText('6.1 Sol').closest('.jini-composer-footer-accessories')!,
      sendGroup: screen.getByRole('button', { name: 'Send' }).closest('.jini-composer-send-group')!,
    };
  }

  it('keeps the picker and send in one trailing group on a footer row that never wraps', () => {
    const { footer, accessories, sendGroup } = renderFooter();
    const trailing = accessories.parentElement!;

    expect(trailing.className).toBe('jini-composer-footer-trailing');
    expect(sendGroup.parentElement).toBe(trailing);
    expect(trailing.parentElement).toBe(footer);
    expect(getComputedStyle(footer).flexWrap).toBe('nowrap');
    expect(getComputedStyle(footer).minWidth).toBe('0');
    expect(getComputedStyle(trailing).marginLeft).toBe('auto');
  });

  it('gives the trailing group a zero minimum so it shrinks instead of overflowing the row', () => {
    const { accessories } = renderFooter();
    const style = getComputedStyle(accessories.parentElement!);

    expect(style.flexBasis).toBe('0%');
    expect(style.flexGrow).toBe('1');
    expect(style.maxWidth).toBe('max-content');
    // Owner report, 2026-12-16: a min-content floor here made the row wider than a 380px dock and
    // laid Send out past the right edge. The group must be allowed to shrink.
    expect(style.minWidth).toBe('0');
  });

  it('gives the model label a one-character min-content so it truncates instead of overflowing the row', () => {
    const { accessories } = renderFooter();
    const label = document.createElement('span');
    label.className = 'jini-runtime-dropup-trigger__label';
    accessories.querySelector('.jini-runtime-dropup-trigger')!.append(label);
    const style = getComputedStyle(label);

    expect(style.whiteSpace).toBe('normal');
    expect(style.wordBreak).toBe('break-all');
    expect(style.getPropertyValue('-webkit-line-clamp')).toBe('1');
  });

  it('lets the leading slot give way first, never wider than its content', () => {
    const { leading } = renderFooter();
    const style = getComputedStyle(leading);

    expect(style.flexBasis).toBe('0%');
    expect(style.flexGrow).toBe('1');
    expect(style.maxWidth).toBe('max-content');
  });

  // The footer floor is lower than the picker's own 4.5em (owner, 2026-12-14: Send, Stop and a whole
  // effort label must fit beside the picker at a 320px dock), but it is still a floor: chevron plus a
  // character.
  it('keeps the model chevron inside its trigger when the label truncates', () => {
    renderFooter();

    expect(getComputedStyle(screen.getByText('6.1 Sol')).minWidth).toBe('2.5em');
  });

  it('keeps the picker floor outside the composer footer', () => {
    render(
      <div className="jini-chat-pane">
        <style>{CHAT_PANE_STYLES}</style>
        <div className="jini-runtime-picker"><button type="button" className="jini-runtime-dropup-trigger">6.1 Sol</button></div>
      </div>,
    );

    expect(getComputedStyle(screen.getByText('6.1 Sol')).minWidth).toBe('4.5em');
  });

  // Owner, 2026-12-14: at 320px with a draft the effort read "Hi…". The level stays whole; only the
  // model label gives way.
  it('never shrinks the effort label in the footer, so only the model label gives way', () => {
    const { accessories } = renderFooter();
    const effort = document.createElement('button');
    effort.className = 'jini-runtime-dropup-trigger jini-runtime-dropup-trigger--effort';
    accessories.querySelector('.jini-runtime-picker')!.append(effort);
    const style = getComputedStyle(effort);

    expect(style.flexShrink).toBe('0');
    expect(style.flexGrow).toBe('0');
    expect(style.minWidth).toBe('max-content');
    expect(CHAT_PANE_STYLES).toMatch(/\n\.jini-runtime-dropup-trigger--effort \{ flex: none; \}/);
  });

  // Owner, 2026-12-14: the gaps between the footer icons were wide enough to push controls onto a
  // second line. Every footer control is a 28px hit target with a 2px gap between them.
  it('packs the footer controls at 28px with 2px gaps', () => {
    const { footer, accessories, sendGroup } = renderFooter();

    expect(getComputedStyle(footer).gap).toBe('2px');
    expect(getComputedStyle(accessories.parentElement!).gap).toBe('2px');
    expect(getComputedStyle(sendGroup).gap).toBe('4px');
    expect(getComputedStyle(screen.getByText('6.1 Sol')).height).toBe('28px');
    expect(CHAT_PANE_STYLES).toMatch(/\.jini-composer-attach \{[^}]*flex: none;[^}]*width: 28px;[^}]*height: 28px;/);
  });

  // Owner report, 2026-12-16 (Open-Marketing, 380px dock): the accessories and trailing groups'
  // min-content floors made the row wider than the dock, laying Send out past the right edge.
  // Every group between the edges now gives way; only the send group keeps its size.
  it('lets the footer groups shrink while the send group stays fixed', () => {
    const { leading, accessories, sendGroup } = renderFooter();
    const trailing = accessories.parentElement!;

    expect(getComputedStyle(leading).minWidth).toBe('0');
    expect(getComputedStyle(accessories).minWidth).toBe('0');
    expect(getComputedStyle(trailing).minWidth).toBe('0');
    expect(getComputedStyle(sendGroup).flexGrow).toBe('0');
    expect(getComputedStyle(sendGroup).flexShrink).toBe('0');
    expect(CHAT_PANE_STYLES).toMatch(/\.jini-composer-send-group \{[^}]*flex: none;[^}]*gap: 4px;/);
  });

  // reference.css is the opt-in structural copy of these rules; it must not drift back to a floor.
  it('keeps the reference stylesheet in sync: both footer groups give way', () => {
    expect(reference).toMatch(/\.jini-composer-footer-accessories \{[^}]*min-width: 0;/);
    expect(reference).toMatch(/\.jini-composer-footer-trailing \{[^}]*min-width: 0;/);
  });
});
