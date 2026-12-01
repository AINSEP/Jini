import { describe, expect, it, vi } from 'vitest';
import { createBrowserViewerClipboard } from '../dependencies.js';

describe('createBrowserViewerClipboard', () => {
  it('delegates to navigator.clipboard.writeText', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const clipboard = createBrowserViewerClipboard();
    const result = await clipboard.copyText('hello');
    expect(result).toBe(true);
    expect(writeText).toHaveBeenCalledWith('hello');
    vi.unstubAllGlobals();
  });
});
