// Load the real SDK before timing the confirmation fixture's DOM assertions.
import '@mcp-ui/client';
import { render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { mountSurface } from '../../../features/mcp-ui/__tests__/surfaces/mount-surface.js';
import { CONFIRM_DWELL_MS } from '../../../features/mcp-ui/surfaces/confirmation.js';
import { ConfirmationHostFixture, confirmationFixture } from './confirmation-host.fixture.js';

it('binds the isolated proxy and relays only a human confirmation to its one-time exchange', async () => {
  const origin = 'https://host.example.test';
  const onDecision = vi.fn();
  const fixture = confirmationFixture(onDecision);
  const { container } = render(<ConfirmationHostFixture origin={origin} fixture={fixture} />);
  await waitFor(() => expect(container.querySelector('iframe')).toBeInTheDocument());
  const frame = container.querySelector('iframe')!;
  expect(new URL(frame.src).origin).toBe('null');
  expect(decodeURIComponent(frame.src).split('\n')).toContain(`  var hostOrigin = "${origin}";`);

  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  try {
    const surface = mountSurface(fixture.resource.resource.text!);
    vi.advanceTimersByTime(CONFIRM_DWELL_MS);
    surface.click('confirm');
    expect(surface.calls).toEqual([]);
    expect(onDecision).not.toHaveBeenCalled();

    surface.trustedClick('confirm');
    expect(surface.calls).toHaveLength(1);
    const call = surface.calls[0]!;
    const request = { name: call.tool, arguments: call.params };
    expect(() => fixture.handle({ ...request, name: 'unrelated_tool' })).toThrow('No pending confirmation');
    await surface.settle('resolve', fixture.handle(request));
    expect(onDecision).toHaveBeenCalledExactlyOnceWith('confirm');
    expect(() => fixture.handle(request)).toThrow('No pending confirmation');
  } finally {
    vi.useRealTimers();
  }
});
