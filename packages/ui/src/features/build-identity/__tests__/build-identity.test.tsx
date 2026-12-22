// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { reloadCurrentTab } from '@jini-ai/core/stale-chunk';
import { StaleBuildNotice } from '../index.js';

vi.mock('@jini-ai/core/stale-chunk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@jini-ai/core/stale-chunk')>()),
  reloadCurrentTab: vi.fn(),
}));

describe('StaleBuildNotice', () => {
  it('appears only for a changed identity, stays dismissed per identity and reloads on click', async () => {
    let answer: () => Promise<unknown> = async () => 'one';
    const source = vi.fn(() => answer());
    const view = render(<StaleBuildNotice source={source} />);
    const comeBack = async (event: string) => {
      await act(async () => { window.dispatchEvent(new Event(event)); });
    };
    await act(async () => {});
    expect(screen.queryByRole('status')).toBeNull();

    answer = async () => { throw new Error('offline'); };
    await comeBack('focus');
    answer = async () => ({ not: 'a string' });
    await comeBack('online');
    expect(screen.queryByRole('status')).toBeNull();

    answer = async () => 'two';
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(screen.getByRole('status').textContent).toContain('older version');
    expect(reloadCurrentTab).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reloadCurrentTab).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await comeBack('focus');
    expect(screen.queryByRole('status')).toBeNull();
    answer = async () => 'three';
    await comeBack('focus');
    expect(screen.getByRole('status')).toBeTruthy();

    view.unmount();
    const reads = source.mock.calls.length;
    await comeBack('focus');
    expect(source).toHaveBeenCalledTimes(reads);
  });

  it('reads an endpoint uncached, ignores an error answer and does not overlap requests', async () => {
    const replies: Array<(response: Response) => void> = [];
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) => new Promise<Response>((resolve) => { replies.push(resolve); }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(<StaleBuildNotice source="/build" />);
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]?.[1]?.cache).toBe('no-store');
      const settle = async (body: string, status = 200) => {
        await act(async () => { replies.shift()?.(new Response(body, { status })); });
      };
      const comeBack = async () => { await act(async () => { window.dispatchEvent(new Event('focus')); }); };
      await settle('{"buildIdentity":"one"}');
      await comeBack();
      await settle('{"buildIdentity":"two"}', 502);
      expect(screen.queryByRole('status')).toBeNull();
      await comeBack();
      await settle('{"buildIdentity":"two"}');
      expect(screen.getByRole('status')).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
