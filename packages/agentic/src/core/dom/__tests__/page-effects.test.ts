import { describe, expect, it, vi } from 'vitest';
import { createPageEffects } from '../index.js';

function fixture(reducedMotion = false) {
  const callbacks: Array<() => void> = [];
  const schedule = vi.fn(({ callback }: { callback: () => void }) => {
    callbacks.push(callback);
    return callback;
  });
  const cancel = vi.fn();
  const scroll = vi.fn();
  const effects = createPageEffects({
    timers: { schedule, cancel }, scroll, reducedMotion: () => reducedMotion,
    highlightClass: 'focus-marker', fadeAnimationName: 'marker-fade', cleanupFallbackMs: 200,
  });
  return { effects, callbacks, schedule, cancel, scroll };
}

describe('createPageEffects', () => {
  it('disposes immediately and ignores late timers without affecting another owner', () => {
    const { effects, callbacks, schedule, cancel, scroll } = fixture();
    const { effects: replacement } = fixture();
    const element = document.createElement('div');
    effects.applyHighlight({ element });
    expect(element.classList.contains('focus-marker')).toBe(true);
    effects.dispose();
    expect(element.classList.contains('focus-marker')).toBe(false);
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ handle: callbacks[0] });
    replacement.applyHighlight({ element });
    callbacks[0]!();
    effects.scrollToElement({ element });
    effects.applyHighlight({ element });
    expect(element.classList.contains('focus-marker')).toBe(true);
    expect(scroll).not.toHaveBeenCalled();
    expect(schedule).toHaveBeenCalledTimes(1);
    replacement.dispose();
  });

  it('skips highlight animation and uses instant scrolling for reduced motion', () => {
    const { effects, schedule, scroll } = fixture(true);
    const element = document.createElement('div');
    effects.applyHighlight({ element });
    effects.scrollToElement({ element });
    expect(element.classList.contains('focus-marker')).toBe(false);
    expect(schedule).not.toHaveBeenCalled();
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ element, options: { behavior: 'instant', block: 'center' } });
  });

  it('uses the configured fade and ignores stale timers and descendant animation events', () => {
    const { effects, callbacks, schedule } = fixture();
    const first = document.createElement('div');
    const second = document.createElement('div');
    const child = second.appendChild(document.createElement('span'));
    effects.applyHighlight({ element: first });
    effects.applyHighlight({ element: second });
    callbacks[0]!();
    const fade = () => Object.assign(new Event('animationend', { bubbles: true }), { animationName: 'marker-fade' });
    child.dispatchEvent(fade());
    expect(second.classList.contains('focus-marker')).toBe(true);
    expect(schedule).toHaveBeenLastCalledWith({ delayMs: 200, callback: callbacks[1] });
    second.dispatchEvent(fade());
    expect(second.classList.contains('focus-marker')).toBe(false);
  });
});
