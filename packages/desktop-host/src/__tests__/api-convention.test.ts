import { describe, expect, it } from 'vitest';
import { createElectronWindowLifecyclePort } from '../electron/electron-window-lifecycle.js';
import { createFakeBrowserWindowFactory } from '../electron/__tests__/fixtures.js';
import { RenderServiceError } from '../render-service.js';

describe('required args and optional args', () => {
  it('keeps window URLs required and size/show optional through the injected factory', async () => {
    const { factory, windows } = createFakeBrowserWindowFactory({});
    const seen: unknown[] = [];
    const lifecycle = createElectronWindowLifecyclePort({
      createBrowserWindow: (requiredArgs, optionalArgs) => {
        seen.push([requiredArgs, optionalArgs]);
        return factory(requiredArgs, optionalArgs);
      },
    });
    const handle = await lifecycle.createWindow({ url: 'https://example.test/' }, { width: 720, show: false });
    expect(seen).toEqual([[{}, { show: false, width: 720 }]]);
    expect(windows).toHaveLength(1);
    expect(lifecycle.getMainWindow()).toBe(handle);
    windows[0]!.close();
    expect(lifecycle.getMainWindow()).toBeNull();
  });

  it('preserves error names, messages and codes with required constructor args', () => {
    const error = new RenderServiceError({ message: 'stopped', code: 'aborted' });
    expect({ name: error.name, message: error.message, code: error.code }).toEqual({ name: 'RenderServiceError', message: 'stopped', code: 'aborted' });
  });
});
