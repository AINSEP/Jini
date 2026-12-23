import { describe, expect, it, vi } from 'vitest';
import { ANONYMOUS_PRODUCT_USER, createAnonymousProductAnalytics } from '../product/index.js';

describe('anonymous product analytics', () => {
  it('sends events under one shared subject, never identifies, and stops at the switch', () => {
    const inner = { capture: vi.fn(), identify: vi.fn(), captureAiGeneration: vi.fn() };
    let on = true;
    const port = createAnonymousProductAnalytics({ inner, enabled: () => on });
    port.capture({ name: 'onboarding.step', userId: 'device-42', properties: { step: 'welcome' } });
    port.identify({ userId: 'device-42', traits: { plan: 'free' } });
    on = false;
    port.capture({ name: 'onboarding.done', userId: 'device-42' });
    expect(inner.capture.mock.calls).toEqual([[{ name: 'onboarding.step', userId: ANONYMOUS_PRODUCT_USER, properties: { step: 'welcome' } }]]);
    expect(inner.identify).not.toHaveBeenCalled();
    expect(port.captureAiGeneration).toBeUndefined();
  });
});
