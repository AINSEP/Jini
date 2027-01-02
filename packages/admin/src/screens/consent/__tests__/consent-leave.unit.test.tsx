// @vitest-environment jsdom
import { agentHandle } from '@jini-ai/core/agent-handles';
import { act, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BEFORE_LINK_NAVIGATION_EVENT, navigate } from '../../../browser/index.js';
import { renderWithAdminKit } from '../../../react/__tests__/render-with-admin-kit.js';
import { useAdminKit } from '../../../react/kit.js';
import { fakeAdminKit } from '../../../react/testing-kit.js';
import type { ConsentTimers } from '../consent-autosave.js';
import { consentTranslation } from '../consent-i18n.js';
import { CookieConsent, type ConsentScreenFieldsProps, type ConsentScreenUi } from '../CookieConsent.js';
import type { ConsentDraftSaved, ConsentRevisionsPort } from '../settings.hooks.js';
import { useConsentPage, useConsentPreview, useConsentPreviewScale, useConsentReadiness } from '../use-consent-page.hooks.js';
import { conflict, CONSENT_CONFIG, consentErrors, consentSnapshot, fakeConsentPort, RequestFailure, revision, saved } from './consent-fixtures.js';

/** @file Leaving the screen, and publishing, never drop an edit made in the meantime. */

const t = (key: string) => key;

function manualTimers() {
  let next: (() => void) | null = null;
  const timers: ConsentTimers = { setTimeout: ({ callback }) => { next = callback; return callback; }, clearTimeout: ({ handle }) => { if (handle === next) next = null; } };
  return { timers, fire: () => { const callback = next; next = null; callback?.(); } };
}

function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function mountPage(port: ConsentRevisionsPort) {
  const { timers, fire } = manualTimers();
  const onLeaveSaveFailed = vi.fn();
  const hook = renderHook(() => useConsentPage({ port, t, errors: consentErrors }, { timers, onLeaveSaveFailed }));
  await waitFor(() => expect(hook.result.current.value).not.toBeNull());
  return { ...hook, fire, onLeaveSaveFailed };
}

const draftPort = (overrides: Partial<ConsentRevisionsPort>) => fakeConsentPort({ get: async () => consentSnapshot({ draft: revision('d1') }), ...overrides });

describe('leaving the screen', () => {
  it('saves an edit that is still waiting for the autosave delay', async () => {
    const saveDraft = vi.fn(async () => saved('d2'));
    const page = await mountPage(draftPort({ saveDraft }));
    act(() => page.result.current.onChange({ patch: { title: 'Last words' } }));
    page.unmount();
    expect(saveDraft).toHaveBeenCalledExactlyOnceWith({ config: { ...CONSENT_CONFIG, title: 'Last words' }, expectedDraftId: 'd1' });
    await act(async () => { page.fire(); });
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(page.onLeaveSaveFailed).not.toHaveBeenCalled();
  });

  it('saves an edit made during a running save after it, with its draft id', async () => {
    const first = held<ConsentDraftSaved>();
    const saveDraft = vi.fn<ConsentRevisionsPort['saveDraft']>().mockReturnValueOnce(first.promise).mockResolvedValueOnce(saved('d3'));
    const page = await mountPage(draftPort({ saveDraft }));
    act(() => page.result.current.onChange({ patch: { title: 'One' } }));
    act(() => page.fire());
    act(() => page.result.current.onChange({ patch: { title: 'Two' } }));
    page.unmount();
    await act(async () => { first.resolve(saved('d2')); });
    expect(saveDraft.mock.calls.map(([call]) => [call.config.title, call.expectedDraftId])).toEqual([['One', 'd1'], ['Two', 'd2']]);
  });

  it('does not send a save already running a second time, nor one with no edits', async () => {
    const first = held<ConsentDraftSaved>();
    const saveDraft = vi.fn(() => first.promise);
    const page = await mountPage(draftPort({ saveDraft }));
    act(() => page.result.current.onChange({ patch: { title: 'One' } }));
    act(() => page.fire());
    page.unmount();
    await act(async () => { first.resolve(saved('d2')); });
    expect(saveDraft).toHaveBeenCalledTimes(1);
    const idle = await mountPage(draftPort({ saveDraft }));
    idle.unmount();
    expect(saveDraft).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a refusal', new RequestFailure({ message: 'Disk full.', status: 500 }), 'Disk full.'],
    ['a conflict', conflict(), 'Someone else changed this. Reload to see it.'],
  ])('reports %s of that last save, because the screen is gone', async (_label, error, message) => {
    const page = await mountPage(draftPort({ saveDraft: () => Promise.reject(error) }));
    act(() => page.result.current.onChange({ patch: { title: 'Last words' } }));
    await act(async () => { page.unmount(); });
    expect(page.onLeaveSaveFailed).toHaveBeenCalledExactlyOnceWith({ message });
  });
});

describe('leaving after a save that failed', () => {
  const refusal = (message = 'Disk full.') => new RequestFailure({ message, status: 500 });

  /** Leaves while the save of "One" is running and "Two" waits behind it. */
  async function leaveWithTwo(second: Promise<ConsentDraftSaved>) {
    const first = held<ConsentDraftSaved>();
    const saveDraft = vi.fn<ConsentRevisionsPort['saveDraft']>().mockReturnValueOnce(first.promise).mockReturnValueOnce(second);
    const page = await mountPage(draftPort({ saveDraft }));
    act(() => page.result.current.onChange({ patch: { title: 'One' } }));
    act(() => page.fire());
    act(() => page.result.current.onChange({ patch: { title: 'Two' } }));
    page.unmount();
    await act(async () => { first.reject(refusal('First.')); });
    expect(saveDraft.mock.calls.map(([call]) => call.config.title)).toEqual(['One', 'Two']);
    return page;
  }

  it('says nothing when the newer save behind it stored everything', async () => {
    expect((await leaveWithTwo(Promise.resolve(saved('d2')))).onLeaveSaveFailed).not.toHaveBeenCalled();
  });

  it('says once that the newer save behind it failed too', async () => {
    const second = Promise.reject(refusal('Second.'));
    second.catch(() => {});
    expect((await leaveWithTwo(second)).onLeaveSaveFailed).toHaveBeenCalledExactlyOnceWith({ message: 'Second.' });
  });

  async function refusedPage(saveDraft: ReturnType<typeof vi.fn<ConsentRevisionsPort['saveDraft']>>) {
    const page = await mountPage(draftPort({ saveDraft: saveDraft.mockRejectedValueOnce(refusal()) }));
    act(() => page.result.current.onChange({ patch: { title: 'Refused' } }));
    await act(async () => { page.fire(); });
    expect(page.result.current.saveState).toBe('error');
    return page;
  }

  it('does not send the refused edits again once the person agreed to lose them', async () => {
    const saveDraft = vi.fn<ConsentRevisionsPort['saveDraft']>();
    const page = await refusedPage(saveDraft);
    act(() => page.result.current.discardRefused!());
    await act(async () => { page.unmount(); });
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(page.onLeaveSaveFailed).not.toHaveBeenCalled();
  });

  it('still saves an edit made after the refusal, which was never sent', async () => {
    const saveDraft = vi.fn<ConsentRevisionsPort['saveDraft']>().mockResolvedValue(saved('d2'));
    const page = await refusedPage(saveDraft);
    act(() => page.result.current.onChange({ patch: { title: 'Newer' } }));
    act(() => page.result.current.discardRefused!());
    await act(async () => { page.unmount(); });
    expect(saveDraft).toHaveBeenCalledTimes(2);
    expect(saveDraft.mock.lastCall![0].config.title).toBe('Newer');
  });
});

it.each([
  ['succeeded', () => saved('d2')],
  ['failed', () => { throw new RequestFailure({ message: 'Disk full.', status: 500 }); }],
])('reload reads the settings only after the save it set off has %s', async (_name, settle) => {
  const save = held<void>();
  const get = vi.fn(async () => consentSnapshot({ draft: revision('d1') }));
  const page = await mountPage(draftPort({ get, saveDraft: async () => { await save.promise; return settle(); } }));
  act(() => page.result.current.onChange({ patch: { title: 'Last words' } }));
  await act(async () => { page.result.current.reload(); });
  expect(get).toHaveBeenCalledTimes(1);
  await act(async () => { save.resolve(); });
  expect(get).toHaveBeenCalledTimes(2);
});

it('a publish that finishes after a newer draft was saved keeps that draft id', async () => {
  const response = held<Awaited<ReturnType<ConsentRevisionsPort['publish']>>>();
  const publish = vi.fn(() => response.promise);
  const page = await mountPage(draftPort({ publish, saveDraft: async () => saved('d2') }));
  let publishing!: Promise<void>;
  act(() => { publishing = page.result.current.publish(); });
  act(() => page.result.current.onChange({ patch: { title: 'Newer' } }));
  await act(async () => { page.fire(); });
  await act(async () => { response.resolve({ published: true, revisionId: 'd1' }); await publishing; });
  expect(page.result.current).toMatchObject({ draftId: 'd2', hasUnpublished: true, canPublish: true });
  await act(async () => { await page.result.current.publish(); });
  expect(publish).toHaveBeenLastCalledWith({ draftId: 'd2', expectedPublishedId: 'd1' });
});

describe('the unsaved-changes guard', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  async function mountScreen(saveDraft: ConsentRevisionsPort['saveDraft']) {
    let fields!: ConsentScreenFieldsProps;
    const BannerFields = (props: ConsentScreenFieldsProps) => { fields = props; return <p>Banner fields</p>; };
    const ui: ConsentScreenUi = { BannerFields, LookFields: () => null, RulesFields: () => null, PreviewFrame: () => null, previewDesktopWidth: 1024, previewScale: () => 1 };
    const onLeaveSaveFailed = vi.fn();
    const { unmount } = renderWithAdminKit(<CookieConsent onLeaveSaveFailed={onLeaveSaveFailed} hooks={{ useConsentPage, useConsentReadiness, useConsentPreview, useConsentPreviewScale, useAdminKit }} agentHandle={agentHandle} tabId="banner"
      port={draftPort({ saveDraft })} useTranslate={() => consentTranslation({ locale: 'en', productName: 'Acme' })} errors={consentErrors} ui={ui} delays={{ autosaveMs: 0, previewMs: 0 }} />, { kit: fakeAdminKit() });
    await screen.findByText('Banner fields');
    return { unmount, onLeaveSaveFailed, edit: (title: string) => act(async () => { fields.onChange({ patch: { title } }); await new Promise(resolve => setTimeout(resolve, 5)); }) };
  }
  /** True when the link navigation may go on. */
  const followLink = () => window.dispatchEvent(new Event(BEFORE_LINK_NAVIGATION_EVENT, { cancelable: true }));

  it('asks before a link leaves edits that could not be saved, and not otherwise', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const saveDraft = vi.fn<ConsentRevisionsPort['saveDraft']>().mockRejectedValueOnce(new RequestFailure({ message: 'Disk full.', status: 500 })).mockResolvedValue(saved('d2'));
    const page = await mountScreen(saveDraft);
    expect(followLink()).toBe(true);
    await page.edit('Refused');
    expect(followLink()).toBe(false);
    expect(confirm).toHaveBeenCalledTimes(1);
    await page.edit('Accepted');
    expect(followLink()).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('leaves without the refused edits once the person agreed to that', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const saveDraft = vi.fn<ConsentRevisionsPort['saveDraft']>().mockRejectedValue(new RequestFailure({ message: 'Disk full.', status: 500 }));
    const page = await mountScreen(saveDraft);
    await page.edit('Refused');
    expect(followLink()).toBe(true);
    await act(async () => { page.unmount(); });
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(page.onLeaveSaveFailed).not.toHaveBeenCalled();
  });

  it.each([false, true])('does not ask for a link to another tab of this screen (hash routes: %s)', async hashRouting => {
    const start = window.location.href;
    window.history.replaceState(null, '', hashRouting ? '/admin/#/consent?tab=banner' : '/admin/consent?tab=banner');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const page = await mountScreen(vi.fn().mockRejectedValue(new RequestFailure({ message: 'Disk full.', status: 500 })));
    await page.edit('Refused');
    const follow = (routePath: string) => { navigate({ routePath, window }, { fromInternalLink: true, hashRouting }); return window.location.href; };
    expect(follow('/consent?tab=rules')).toMatch(/\/consent\?tab=rules$/);
    expect(confirm).not.toHaveBeenCalled();
    expect(follow('/posts')).toMatch(/\/consent\?tab=rules$/);
    expect(confirm).toHaveBeenCalledTimes(1);
    window.history.replaceState(null, '', start);
  });

  it('lets a link go while a save is on its way: leaving finishes it', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const page = await mountScreen(() => new Promise(() => {}));
    await page.edit('Saving');
    expect(followLink()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });
});
