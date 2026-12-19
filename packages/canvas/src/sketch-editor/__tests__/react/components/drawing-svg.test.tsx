import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createFakeSketchEditorDependencies, SketchEditor } from '../../../index.js';
import type { SketchEditorEnginePort, SketchEditorProps } from '../../../index.js';

const svgNs = 'http://www.w3.org/2000/svg';
const live = { id: 'live', isDeleted: false };
const files = { asset: { id: 'asset' } };
const scene = {
  elements: [live, { id: 'deleted', isDeleted: true }],
  appState: { viewBackgroundColor: '#abcdef', openMenu: 'canvas' },
  files,
};

function mount(overrides: Partial<SketchEditorEnginePort>, props: Partial<SketchEditorProps> = {}) {
  render(<SketchEditor scene={scene} fileName="drawing.sketch" onSave={vi.fn()}
    onSceneChange={vi.fn()} {...props} dependencies={createFakeSketchEditorDependencies(overrides)} />);
}

describe('Drawing SVG export', () => {
  it('forwards the current authorized drawing once and saves serialized SVG bytes once', async () => {
    const svg = document.createElementNS(svgNs, 'svg');
    const path = document.createElementNS(svgNs, 'path');
    path.setAttribute('d', 'M0 0 L10 10');
    svg.append(path);
    const exportToSvg = vi.fn(async () => svg);
    const exportToBlob = vi.fn();
    const onExportSvg = vi.fn<NonNullable<SketchEditorProps['onExportSvg']>>(async () => {});
    mount({ exportToSvg, exportToBlob }, { onExportSvg });

    await userEvent.click(screen.getByRole('button', { name: 'Export drawing SVG' }));
    await waitFor(() => expect(onExportSvg).toHaveBeenCalledTimes(1));
    expect(exportToSvg).toHaveBeenCalledExactlyOnceWith({
      elements: [live],
      appState: { viewBackgroundColor: '#abcdef', exportBackground: true },
      files,
    });
    expect(exportToBlob).not.toHaveBeenCalled();
    const [{ bytes, mime }] = onExportSvg.mock.calls[0]!;
    expect(mime).toBe('image/svg+xml');
    const parsed = new DOMParser().parseFromString(new TextDecoder().decode(bytes), mime);
    expect(parsed.documentElement.namespaceURI).toBe(svgNs);
    expect(parsed.querySelector('path')?.getAttribute('d')).toBe('M0 0 L10 10');
  });

  it('hides only SVG when the engine does not export it', () => {
    mount({ exportToSvg: undefined }, { onExportSvg: vi.fn(), onExportImage: vi.fn() });
    expect(screen.queryByRole('button', { name: 'Export drawing SVG' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Export image' })).toBeEnabled();
  });

  it('hides SVG when the host did not bind a save callback', () => {
    const exportToSvg = vi.fn();
    mount({ exportToSvg });
    expect(screen.queryByRole('button', { name: 'Export drawing SVG' })).toBeNull();
    expect(exportToSvg).not.toHaveBeenCalled();
  });
});
