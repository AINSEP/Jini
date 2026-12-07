import { render, screen } from '@testing-library/react';
import { ArtifactView, createDefaultRendererRegistry, I18nProvider, type ArtifactFile } from '@jini-ai/ui/renderers';
import { expect, it } from 'vitest';
import { AnnotationCanvas, createFakeAnnotationCanvasPort } from '../annotation-canvas/index.js';

const registry = createDefaultRendererRegistry();
const htmlFile: ArtifactFile = {
  name: 'index.html',
  kind: 'html',
  content: '<p>hi</p>',
  manifest: { version: 1, kind: 'html', title: 'Index', entry: 'index.html', renderer: 'html', exports: [] },
};

/**
 * Wraps whatever this artifact resolves to render (a built-in renderer, a
 * host slot, or the fallback message) in an `<AnnotationCanvas>` overlay —
 * this is the annotation-canvas feature's actual integration point with
 * the renderer-registry pipeline, rather than a standalone component a
 * caller bolts on separately. Omit entirely to render without any
 * annotation overlay.
 *
 * The host supplies the overlay through slots.wrapContent now.
 */
it('composes the real annotation toolbar with the sandbox through the UI renderer slot', () => {
  const { container } = render(
    <I18nProvider dictionary={{ 'Annotation tools': 'Outils d’annotation' }}>
      <ArtifactView file={htmlFile} registry={registry} slots={{
        wrapContent: content => <AnnotationCanvas active port={createFakeAnnotationCanvasPort()}>{content}</AnnotationCanvas>,
      }} />
    </I18nProvider>,
  );
  expect(screen.getByRole('toolbar', { name: 'Outils d’annotation' })).toBeInTheDocument();
  expect(container.querySelector('iframe')?.srcdoc).toContain('<p>hi</p>');
});

it('keeps the real annotation overlay available for unhandled artifacts', () => {
  render(<ArtifactView file={{ name: 'data.bin', kind: 'binary', content: '' }} registry={registry} slots={{
    wrapContent: content => <AnnotationCanvas active port={createFakeAnnotationCanvasPort()}>{content}</AnnotationCanvas>,
  }} />);
  expect(screen.getByRole('toolbar', { name: 'Annotation tools' })).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('No renderer is registered for this artifact.');
});
