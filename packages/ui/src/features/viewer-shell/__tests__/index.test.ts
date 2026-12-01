import { describe, expect, it } from 'vitest';
import * as viewerShell from '../index.js';

/**
 * A barrel-only smoke test: every other test in this feature imports from
 * the concrete module (`./dependencies.js`, etc.) rather than
 * `./index.js`, so nothing else actually loads/exercises this file's
 * re-export statements. Importing the barrel here both closes that coverage
 * gap and catches a real class of bug — a typo'd or missing re-export name
 * that unit tests hitting the concrete modules directly would never notice.
 */
describe('viewer-shell barrel (index.ts)', () => {
  it('re-exports the dependency factories and hooks/components as functions', () => {
    expect(typeof viewerShell.createBrowserViewerClipboard).toBe('function');
    expect(typeof viewerShell.useCopyToClipboard).toBe('function');
    expect(typeof viewerShell.useWiredCopyToClipboard).toBe('function');
    expect(typeof viewerShell.CodeWithLines).toBe('function');
    expect(typeof viewerShell.CodeWrapToggle).toBe('function');
    expect(typeof viewerShell.useCodeWrap).toBe('function');
  });
});
