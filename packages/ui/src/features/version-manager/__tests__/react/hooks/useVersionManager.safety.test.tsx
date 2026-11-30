import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useVersionManager } from '../../../react/hooks/useVersionManager.js';
import type { VersionManagerDependencies, VersionManagerPort } from '../../../ports.js';
import type { VersionManagerFileRef, VersionRecord } from '../../../types.js';

const FILE = { scopeId: 'scope-a', name: 'a.html' };
const CURRENT: VersionRecord = { id: 'current', version: 2, current: true, createdAt: 1000, source: 'ai' };
const OLD: VersionRecord = { ...CURRENT, id: 'old', version: 1, current: false };

function deferred<T>(_args: Record<string, never>) {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture(_args: Record<string, never>) {
  const port: VersionManagerPort = {
    listVersions: vi.fn(async () => [CURRENT, OLD]),
    fetchVersionContent: vi.fn(async () => 'historical body'),
    restoreVersion: vi.fn(async () => ({})),
    resolvePreviewDocument: (_file, content) => `<doc>${content}</doc>`,
    openPreviewInNewTab: vi.fn(),
  };
  const dependencies: VersionManagerDependencies = { versions: port, clipboard: { copyText: async () => true } };
  return { port, dependencies };
}

function mount({ dependencies, currentContent = 'current body' }: {
  dependencies: VersionManagerDependencies;
  currentContent?: string | null;
}) {
  return renderHook(({ fileRef, deps, content }) => useVersionManager(deps, {
    fileRef, currentContent: content, onRestored: vi.fn(),
  }), { initialProps: { fileRef: FILE as VersionManagerFileRef, deps: dependencies, content: currentContent } });
}

describe('version history request and cache safety', () => {
  it('settles a rejected list with a redacted error and retries successfully', async () => {
    const { port, dependencies } = fixture({});
    const request = deferred<VersionRecord[] | null>({});
    port.listVersions = vi.fn().mockReturnValueOnce(request.promise).mockResolvedValue([CURRENT]);
    const { result } = mount({ dependencies });
    await act(async () => { request.reject(new Error('token=secret /private/history')); });
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe('Couldn’t load version history.');
    expect(result.current.versions).toEqual([]);
    expect(result.current.historyFailed).toBe(true);
    await act(async () => { await result.current.retryHistory(); });
    expect(result.current.error).toBeNull();
    expect(result.current.historyFailed).toBe(false);
    expect(result.current.selectedContent).toBe('current body');
  });

  it.each([
    {}, [null], [{ ...CURRENT, id: '' }], [{ ...CURRENT, version: NaN }],
    [{ ...CURRENT, current: 'yes' }], [{ ...CURRENT, prompt: 42 }], [CURRENT, CURRENT],
    [{ ...CURRENT, source: 'unknown' }], [{ ...CURRENT, createdAt: Infinity }],
  ].map((value) => ({ value })))('rejects malformed history %# without fetching or enabling restore', async ({ value }) => {
    const { port, dependencies } = fixture({});
    // A host transport may violate its TypeScript contract at runtime.
    port.listVersions = vi.fn(async () => value as unknown as VersionRecord[]);
    const { result } = mount({ dependencies });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('Couldn’t load version history.');
    expect(result.current.versions).toEqual([]);
    expect(result.current.restoreDisabled).toBe(true);
    expect(port.fetchVersionContent).not.toHaveBeenCalled();
  });

  it.each(['resolve', 'reject'] as const)('ignores a superseded list that later %ss', async (completion) => {
    const { port, dependencies } = fixture({});
    const first = deferred<VersionRecord[] | null>({});
    const second = deferred<VersionRecord[] | null>({});
    port.listVersions = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result, rerender } = mount({ dependencies });
    rerender({ fileRef: { ...FILE, name: 'b.html' }, deps: dependencies, content: 'new file' });
    await act(async () => { second.resolve([{ ...CURRENT, id: 'new' }]); });
    expect(result.current.selectedContent).toBe('new file');
    await act(async () => {
      if (completion === 'resolve') first.resolve([{ ...CURRENT, id: 'obsolete' }]);
      else first.reject(new Error('old request failed'));
    });
    expect(result.current.versions.map(({ id }) => id)).toEqual(['new']);
    expect(result.current.selectedContent).toBe('new file');
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('keeps the latest same-file reload when requests finish in reverse order', async () => {
    const { port, dependencies } = fixture({});
    const first = deferred<VersionRecord[] | null>({});
    const second = deferred<VersionRecord[] | null>({});
    port.listVersions = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result, rerender } = mount({ dependencies });
    rerender({ fileRef: FILE, deps: dependencies, content: 'updated' });
    await act(async () => { second.resolve([CURRENT]); });
    await act(async () => { first.resolve([{ ...CURRENT, id: 'obsolete' }]); });
    expect(result.current.selectedId).toBe(CURRENT.id);
    expect(result.current.selectedContent).toBe('updated');
    expect(result.current.error).toBeNull();
  });

  it('keeps loading until the latest request completes', async () => {
    const { port, dependencies } = fixture({});
    const first = deferred<VersionRecord[] | null>({});
    const second = deferred<VersionRecord[] | null>({});
    port.listVersions = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result, rerender } = mount({ dependencies });
    rerender({ fileRef: FILE, deps: dependencies, content: 'updated' });
    await act(async () => { first.resolve([OLD]); });
    expect(result.current.loading).toBe(true);
    expect(result.current.versions).toEqual([]);
    expect(port.fetchVersionContent).not.toHaveBeenCalled();
    await act(async () => { second.resolve([CURRENT]); });
    expect(result.current.loading).toBe(false);
    expect(result.current.selectedContent).toBe('updated');
  });

  it('retains a good preview when history refresh fails and allows another retry', async () => {
    const { port, dependencies } = fixture({});
    const { result } = mount({ dependencies });
    await waitFor(() => expect(result.current.selectedContent).toBe('current body'));
    port.listVersions = vi.fn().mockRejectedValueOnce(new Error('private history URL')).mockResolvedValue([CURRENT]);
    await act(async () => { await result.current.retryHistory(); });
    expect(result.current.error).toBe('Couldn’t load version history.');
    expect(result.current.selectedContent).toBe('current body');
    expect(result.current.historyFailed).toBe(true);
    await act(async () => { await result.current.retryHistory(); });
    expect(result.current.error).toBeNull();
    expect(result.current.selectedContent).toBe('current body');
    expect(result.current.historyFailed).toBe(false);
  });

  it('handles a synchronous list failure without leaking transport details', async () => {
    const { port, dependencies } = fixture({});
    port.listVersions = vi.fn(() => { throw new Error('secret'); });
    const { result } = mount({ dependencies });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('Couldn’t load version history.');
    expect(result.current.historyFailed).toBe(true);
  });

  it.each(['file', 'scope', 'port'] as const)('isolates cached and pending content after changing %s', async (change) => {
    const { port, dependencies } = fixture({});
    const oldBody = deferred<string | null>({});
    const newBody = deferred<string | null>({});
    port.fetchVersionContent = vi.fn().mockReturnValueOnce(oldBody.promise).mockReturnValueOnce(newBody.promise);
    const { result, rerender } = mount({ dependencies });
    await waitFor(() => expect(result.current.selectedContent).toBe('current body'));
    act(() => result.current.selectVersion(OLD.id));
    const nextPort = change === 'port' ? { ...port } : port;
    const nextDeps = { ...dependencies, versions: nextPort };
    const fileRef = change === 'file' ? { ...FILE, name: 'b.html' } : { ...FILE, scopeId: change === 'scope' ? 'scope-b' : FILE.scopeId };
    rerender({ fileRef, deps: nextDeps, content: 'new current' });
    await waitFor(() => expect(result.current.selectedContent).toBe('new current'));
    await act(async () => { oldBody.resolve('old private body'); });
    act(() => result.current.selectVersion(OLD.id));
    expect(result.current.loadingContent).toBe(true);
    expect(result.current.restoreDisabled).toBe(true);
    act(() => result.current.openInNewTab?.());
    expect(port.openPreviewInNewTab).not.toHaveBeenCalled();
    await act(async () => { newBody.resolve('new historical body'); });
    expect(result.current.selectedContent).toBe('new historical body');
    expect(port.fetchVersionContent).toHaveBeenCalledTimes(2);
  });

  it('clears a previous file preview while the next history is pending', async () => {
    const { port, dependencies } = fixture({});
    const { result, rerender } = mount({ dependencies });
    await waitFor(() => expect(result.current.selectedContent).toBe('current body'));
    port.listVersions = vi.fn(() => deferred<VersionRecord[] | null>({}).promise);
    rerender({ fileRef: { ...FILE, scopeId: 'other' }, deps: dependencies, content: null });
    expect(result.current.loading).toBe(true);
    expect(result.current.selectedContent).toBeNull();
    expect(result.current.previewDocument).toBe('');
    expect(result.current.restoreDisabled).toBe(true);
  });

  it('does not let pending content overwrite a newer current-content seed', async () => {
    const { port, dependencies } = fixture({});
    const pending = deferred<string | null>({});
    port.fetchVersionContent = vi.fn(() => pending.promise);
    const { result, rerender } = mount({ dependencies, currentContent: null });
    await waitFor(() => expect(port.fetchVersionContent).toHaveBeenCalledTimes(1));
    rerender({ fileRef: FILE, deps: dependencies, content: 'latest current body' });
    await waitFor(() => expect(result.current.selectedContent).toBe('latest current body'));
    await act(async () => { pending.resolve('outdated fetched body'); });
    act(() => result.current.selectVersion(OLD.id));
    act(() => result.current.selectVersion(CURRENT.id));
    expect(result.current.selectedContent).toBe('latest current body');
    expect(result.current.error).toBeNull();
  });

  it('rejects malformed preview content and retries a synchronous content failure', async () => {
    const { port, dependencies } = fixture({});
    port.fetchVersionContent = vi.fn()
      .mockResolvedValueOnce({ html: 'invalid' })
      .mockImplementationOnce(() => { throw new Error('secret'); })
      .mockResolvedValueOnce('recovered');
    const { result } = mount({ dependencies });
    await waitFor(() => expect(result.current.selectedContent).toBe('current body'));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      act(() => result.current.selectVersion(OLD.id));
      await waitFor(() => expect(result.current.error).toBe('Couldn’t load this version’s preview.'));
      expect(result.current.selectedContent).toBeNull();
      expect(result.current.restoreDisabled).toBe(true);
      act(() => result.current.selectVersion(CURRENT.id));
    }
    act(() => result.current.selectVersion(OLD.id));
    await waitFor(() => expect(result.current.selectedContent).toBe('recovered'));
    expect(port.fetchVersionContent).toHaveBeenCalledTimes(3);
    expect(result.current.error).toBeNull();
  });

  it('retries failed preview content and retains successful historical cache entries', async () => {
    const { port, dependencies } = fixture({});
    port.fetchVersionContent = vi.fn().mockRejectedValueOnce(new Error('private URL')).mockResolvedValue('recovered');
    const { result } = mount({ dependencies });
    await waitFor(() => expect(result.current.selectedContent).toBe('current body'));
    act(() => result.current.selectVersion(OLD.id));
    await waitFor(() => expect(result.current.error).toBe('Couldn’t load this version’s preview.'));
    act(() => result.current.selectVersion(CURRENT.id));
    act(() => result.current.selectVersion(OLD.id));
    await waitFor(() => expect(result.current.selectedContent).toBe('recovered'));
    act(() => result.current.selectVersion(CURRENT.id));
    act(() => result.current.selectVersion(OLD.id));
    expect(result.current.selectedContent).toBe('recovered');
    expect(port.fetchVersionContent).toHaveBeenCalledTimes(2);
  });

  it('preserves warning-restored current content before the host body catches up', async () => {
    const { port, dependencies } = fixture({});
    const restored = { ...CURRENT, id: 'restored', version: 3, source: 'restore' as const };
    port.listVersions = vi.fn().mockResolvedValueOnce([CURRENT, OLD]).mockResolvedValue([restored, OLD]);
    port.restoreVersion = vi.fn(async () => ({ version: restored, warning: { message: 'Snapshot warning' } }));
    const { result } = mount({ dependencies });
    await waitFor(() => expect(result.current.selectedContent).toBe('current body'));
    act(() => result.current.selectVersion(OLD.id));
    await waitFor(() => expect(result.current.selectedContent).toBe('historical body'));
    await act(async () => { await result.current.restore(); });
    expect(result.current.selectedId).toBe(restored.id);
    expect(result.current.selectedContent).toBe('historical body');
    expect(result.current.error).toBe('Snapshot warning');
    expect(result.current.restoring).toBe(false);
    expect(port.fetchVersionContent).toHaveBeenCalledTimes(1);
  });

  it('does not reload for an equivalent file reference object', async () => {
    const { port, dependencies } = fixture({});
    const { result, rerender } = mount({ dependencies });
    await waitFor(() => expect(result.current.loading).toBe(false));
    rerender({ fileRef: { ...FILE }, deps: dependencies, content: 'current body' });
    expect(port.listVersions).toHaveBeenCalledTimes(1);
    expect(result.current.selectedContent).toBe('current body');
  });
});
