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

function editor(overrides: Partial<SketchEditorEnginePort>, props: Partial<SketchEditorProps> = {}) {
  return <SketchEditor scene={scene} fileName="drawing.sketch" onSave={vi.fn()}
    onSceneChange={vi.fn()} {...props} dependencies={createFakeSketchEditorDependencies(overrides)} />;
}

describe('Drawing SVG export', () => {
  it('forwards the current authorized drawing once and saves serialized SVG bytes once', async () => {
    const svg = document.createElementNS(svgNs, 'svg');
    const path = document.createElementNS(svgNs, 'path');
    path.setAttribute('d', 'M0 0 L10 10');
    const clip = document.createElementNS(svgNs, 'clipPath');
    clip.id = 'frame-clip';
    clip.append(document.createElementNS(svgNs, 'rect'));
    path.setAttribute('clip-path', 'url(#frame-clip)');
    svg.append(clip, path);
    const exportToSvg = vi.fn(async () => svg);
    const exportToBlob = vi.fn();
    const onExportSvg = vi.fn<NonNullable<SketchEditorProps['onExportSvg']>>(async () => {});
    render(editor({ exportToSvg, exportToBlob }, { onExportSvg }));

    await userEvent.click(screen.getByRole('button', { name: 'Export drawing SVG' }));
    await waitFor(() => expect(onExportSvg).toHaveBeenCalledTimes(1));
    expect(exportToSvg).toHaveBeenCalledExactlyOnceWith({
      elements: [live],
      appState: { viewBackgroundColor: '#abcdef', currentItemStrokeColor: '#1c1b1a', name: 'drawing.sketch', exportBackground: true },
      files,
    });
    expect(exportToBlob).not.toHaveBeenCalled();
    const [{ bytes, mime }] = onExportSvg.mock.calls[0]!;
    expect(mime).toBe('image/svg+xml');
    const parsed = new DOMParser().parseFromString(new TextDecoder().decode(bytes), mime);
    expect(parsed.documentElement.namespaceURI).toBe(svgNs);
    expect(parsed.querySelector('path')?.getAttribute('d')).toBe('M0 0 L10 10');
    expect(parsed.querySelector('path')?.getAttribute('clip-path')).toBe('url(#frame-clip)');
    expect(parsed.getElementById('frame-clip')?.localName).toBe('clipPath');
  });

  it.each(['engine', 'host'])('hides only SVG when the %s capability is removed', capability => {
    const onExportSvg = vi.fn();
    const onExportImage = vi.fn();
    const view = render(editor({}, { onExportSvg, onExportImage }));
    expect(screen.getByRole('button', { name: 'Export drawing SVG' })).toBeEnabled();
    view.rerender(capability === 'engine'
      ? editor({ exportToSvg: undefined }, { onExportSvg, onExportImage })
      : editor({}, { onExportImage }));
    expect(screen.queryByRole('button', { name: 'Export drawing SVG' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Export image' })).toBeEnabled();
  });

  it.each([
    ['<use href="#absent"/>', 'an external or unsupported reference'],
    ['<path fill="url(https://example.invalid/paint.svg#paint)"/>', 'unsupported styling or a non-local reference'],
    ['<path style="fill: url(https://example.invalid/paint.svg#paint)"/>', 'unsupported styling or a non-local reference'],
    ['<foreignObject/>', 'an unsupported element'],
    ['<path onclick="return false"/>', 'an unsupported attribute'],
    ['<style>@import "https://example.invalid/style.css";</style>', 'an embedded stylesheet'],
  ])('rejects generated SVG containing %s before saving', async (markup, reason) => {
    const svg = new DOMParser().parseFromString(`<svg xmlns="${svgNs}">${markup}</svg>`, 'image/svg+xml');
    const onExportSvg = vi.fn();
    const warn = vi.fn();
    render(editor({ exportToSvg: async () => svg.documentElement as unknown as SVGSVGElement },
      { onExportSvg, report: { warn } }));
    await userEvent.click(screen.getByRole('button', { name: 'Export drawing SVG' }));
    expect(await screen.findByText(`Drawing SVG contains ${reason}. Details: canvas.document.unsafe`)).toBeVisible();
    expect(onExportSvg).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledExactlyOnceWith({ message: `Drawing SVG contains ${reason}. Details: canvas.document.unsafe` });
  });
});
