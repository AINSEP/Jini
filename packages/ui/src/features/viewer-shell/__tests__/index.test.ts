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
  it('re-exports the constants', () => {
    expect(viewerShell.DEFAULT_VIEWPORT_PRESETS.map((preset) => preset.id)).toEqual(['desktop', 'tablet', 'mobile']);
    expect(viewerShell.COPY_FEEDBACK_RESET_MS).toBeGreaterThan(0);
  });

  it('re-exports the dependency factories and hooks/components as functions', () => {
    expect(typeof viewerShell.createBrowserViewerClipboard).toBe('function');
    expect(typeof viewerShell.createDefaultViewerShellDependencies).toBe('function');
    expect(typeof viewerShell.useCopyToClipboard).toBe('function');
    expect(typeof viewerShell.useWiredCopyToClipboard).toBe('function');
    expect(typeof viewerShell.ViewerShell).toBe('function');
    expect(typeof viewerShell.ViewerEmptyState).toBe('function');
    expect(typeof viewerShell.ViewerFileActions).toBe('function');
    expect(typeof viewerShell.SegmentedToggle).toBe('function');
    expect(typeof viewerShell.ViewportSwitcher).toBe('function');
    expect(typeof viewerShell.ViewportToggleGroup).toBe('function');
    expect(typeof viewerShell.CodeWithLines).toBe('function');
    expect(typeof viewerShell.CodeWrapToggle).toBe('function');
    expect(typeof viewerShell.useCodeWrap).toBe('function');
    expect(typeof viewerShell.JsonPanel).toBe('function');
    expect(typeof viewerShell.ImageViewerBody).toBe('function');
    expect(typeof viewerShell.VideoViewerBody).toBe('function');
    expect(typeof viewerShell.AudioViewerBody).toBe('function');
    expect(typeof viewerShell.SvgSourcePane).toBe('function');
  });
});
