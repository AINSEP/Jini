// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ConsentRevisionsPort } from '../settings.hooks.js';
import { useConsentPage } from '../use-consent-page.hooks.js';
import { consentErrors, consentSnapshot, fakeConsentPort, revision } from './consent-fixtures.js';

it('BUG J-B13: reports the published draft as live despite a later edit', async () => {
  type PublishResult = Awaited<ReturnType<ConsentRevisionsPort['publish']>>;
  let release!: (result: PublishResult) => void;
  const response = new Promise<PublishResult>(resolve => { release = resolve; });
  const publish = vi.fn(() => response);
  const port = fakeConsentPort({ get: async () => consentSnapshot({ draft: revision('d1') }), publish });
  const { result } = renderHook(() => useConsentPage({ port, t: key => key, errors: consentErrors }, {
    timers: { setTimeout: ({ callback }) => callback, clearTimeout: () => {} },
  }));
  await waitFor(() => expect(result.current.canPublish).toBe(true));
  let publishing!: Promise<void>;
  act(() => { publishing = result.current.publish(); });
  expect(publish).toHaveBeenCalledExactlyOnceWith({ draftId: 'd1', expectedPublishedId: null });
  act(() => result.current.onChange({ patch: { enabled: false } }));
  await act(async () => { release({ published: true, revisionId: 'd1' }); await publishing; });
  expect({ live: result.current.liveEnabled, workingCopy: result.current.value?.enabled, publishedCount: result.current.publishedCount }).toEqual({
    live: true, workingCopy: false, publishedCount: 1,
  });
});
