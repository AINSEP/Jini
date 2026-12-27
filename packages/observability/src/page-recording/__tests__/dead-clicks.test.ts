// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createBrowserActivity, recordPage } from '../index.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

function mount() {
  const activity = createBrowserActivity({ labels: { click: ['save'], page: ['/editor'], request: ['/save'] } });
  const reportError = vi.fn();
  const observability = { ...createNoopObservabilityPort({}), reportError };
  const button = document.createElement('button');
  button.setAttribute('data-observability-control', 'save');
  button.setAttribute('data-observability-effect', 'expected');
  document.body.append(button);
  const page = recordPage({ observability, page: '/editor' }, { activity, clickEffectWindowMs: 400 });
  return { activity, button, page, reportError };
}

it.each([['ui.dead_click', 1], ['ui.repeated_dead_click', 3]] as const)('records %s once at the deadline', async (operation, count) => {
  const { button, page, reportError } = mount();
  try {
    for (let i = 0; i < count; i++) button.click();
    await vi.advanceTimersByTimeAsync(399);
    expect(reportError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(reportError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      context: { operation, level: 'warning' },
    }));
  } finally {
    page.dispose();
  }
});

it.each(['focus', 'blur', 'move', 'request', 'dom', 'host', 'dispose', 'noop', 'disabled'] as const)(
  'stays quiet after %s', async effect => {
    const { activity, button, page, reportError } = mount();
    const next = document.createElement('input');
    document.body.append(next);
    // Let setup mutations settle before measuring the click.
    await Promise.resolve();
    if (effect === 'noop') button.removeAttribute('data-observability-effect');
    if (effect === 'disabled') button.disabled = true;
    if (effect === 'blur') next.focus();
    try {
      button.click();
      if (effect === 'focus') next.focus();
      if (effect === 'blur') next.blur();
      if (effect === 'move') page.moved({ page: '/editor' });
      if (effect === 'request') activity.record({ kind: 'request', label: '/save' });
      if (effect === 'dom') next.after(document.createTextNode('Saved'));
      if (effect === 'host') page.changed();
      if (effect === 'dispose') page.dispose();
      await vi.advanceTimersByTimeAsync(401);
      expect(reportError).not.toHaveBeenCalled();
    } finally {
      page.dispose();
    }
  },
);
