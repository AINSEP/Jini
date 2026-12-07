import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ArtifactView } from '../ArtifactView.js';
import { createDefaultRendererRegistry } from '../../../renderers/index.js';
import { RendererRegistry } from '../../../registry.js';
import { I18nProvider } from '../../i18n.js';
import type { ArtifactFile, ArtifactManifest } from '../../../types.js';

const registry = createDefaultRendererRegistry();

// resolveArtifactManifest no longer infers a manifest from a bare file name
// (extension-based inference was removed — see registry.ts), so every test
// below that needs the registry to actually resolve a renderer now attaches
// one of these explicitly instead of relying on 'index.html'/'notes.md' to
// be inferred.
const htmlManifest: ArtifactManifest = { version: 1, kind: 'html', title: 'Index', entry: 'index.html', renderer: 'html', exports: [] };
const markdownManifest: ArtifactManifest = {
  version: 1,
  kind: 'markdown-document',
  title: 'Notes',
  entry: 'notes.md',
  renderer: 'markdown',
  exports: [],
};

describe('ArtifactView', () => {
  it('shows a fallback message when no renderer resolves', () => {
    const file: ArtifactFile = { name: 'data.bin', kind: 'binary', content: '' };
    render(<ArtifactView file={file} registry={registry} />);
    expect(screen.getByRole('status')).toHaveTextContent('No renderer is registered for this artifact.');
  });

  it('renders markdown artifacts inline via renderMarkdownToSafeHtml', () => {
    const file: ArtifactFile = { name: 'notes.md', kind: 'text', content: '# Hello', manifest: markdownManifest };
    const { container } = render(<ArtifactView file={file} registry={registry} />);
    expect(container.querySelector('h1')).toHaveTextContent('Hello');
  });

  it('renders html artifacts through the sandboxed iframe', () => {
    const file: ArtifactFile = { name: 'index.html', kind: 'html', content: '<p>hi</p>', manifest: htmlManifest };
    render(<ArtifactView file={file} registry={registry} />);
    const iframe = document.querySelector('iframe') as HTMLIFrameElement;
    expect(iframe).toBeInTheDocument();
    expect(iframe.srcdoc).toContain('<p>hi</p>');
  });

  it('shows a fallback for a renderer id with no built-in and no slot', () => {
    const file: ArtifactFile = {
      name: 'Widget.tsx',
      kind: 'text',
      content: '',
      manifest: {
        version: 1,
        kind: 'react-component',
        title: 'Widget',
        entry: 'Widget.tsx',
        renderer: 'react-component',
        exports: [],
      },
    };
    render(<ArtifactView file={file} registry={registry} />);
    expect(screen.getByRole('status')).toHaveTextContent('No renderer registered for "react-component"');
  });

  it('prefers a host-supplied slot over built-in rendering', () => {
    const file: ArtifactFile = { name: 'index.html', kind: 'html', content: '<p>hi</p>', manifest: htmlManifest };
    render(
      <ArtifactView
        file={file}
        registry={registry}
        slots={{ renderers: { html: ({ file: f }) => <div data-testid="slot">{f.name}</div> } }}
      />,
    );
    expect(screen.getByTestId('slot')).toHaveTextContent('index.html');
    expect(document.querySelector('iframe')).not.toBeInTheDocument();
  });

  it('translates the fallback message when an I18nProvider dictionary is mounted', () => {
    const file: ArtifactFile = { name: 'data.bin', kind: 'binary', content: '' };
    render(
      <I18nProvider dictionary={{ 'No renderer is registered for this artifact.': 'Aucun moteur de rendu enregistré.' }}>
        <ArtifactView file={file} registry={registry} />
      </I18nProvider>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Aucun moteur de rendu enregistré.');
  });

  it('wraps built-in HTML output without replacing the sandbox', () => {
    const file: ArtifactFile = { name: 'index.html', kind: 'html', content: '<p>hi</p>', manifest: htmlManifest };
    const { container } = render(
      <ArtifactView
        file={file}
        registry={registry}
        slots={{ wrapContent: content => <section aria-label="Host frame">{content}</section> }}
      />,
    );
    const iframe = container.querySelector('iframe');
    expect(screen.getByRole('region', { name: 'Host frame' })).toContainElement(iframe);
    expect(iframe?.srcdoc).toContain('<p>hi</p>');
  });

  it('wraps a custom renderer slot once', () => {
    const file: ArtifactFile = { name: 'index.html', kind: 'html', manifest: htmlManifest };
    const wrapContent = vi.fn((content: ReactNode) => <section aria-label="Host frame">{content}</section>);
    render(<ArtifactView file={file} registry={registry} slots={{
      renderers: { html: () => <p>Custom output</p> }, wrapContent,
    }} />);
    expect(wrapContent).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('region', { name: 'Host frame' })).toContainElement(screen.getByText('Custom output'));
  });

  it('wraps the no-match fallback in the host frame', () => {
    const file: ArtifactFile = { name: 'data.bin', kind: 'binary', content: '' };
    render(
      <ArtifactView
        file={file}
        registry={registry}
        slots={{ wrapContent: content => <section aria-label="Host frame">{content}</section> }}
      />,
    );
    const status = screen.getByRole('status');
    expect(screen.getByRole('region', { name: 'Host frame' })).toContainElement(status);
    expect(status).toHaveTextContent('No renderer is registered for this artifact.');
  });

  it('lets the host intentionally render no content', () => {
    const file: ArtifactFile = { name: 'data.bin', kind: 'binary', content: '' };
    const { container } = render(<ArtifactView file={file} registry={registry} slots={{ wrapContent: () => null }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders without any wrapper when the slot is omitted', () => {
    const file: ArtifactFile = { name: 'data.bin', kind: 'binary', content: '' };
    const { container } = render(<ArtifactView file={file} registry={registry} />);
    expect(container.firstElementChild).toBe(screen.getByRole('status'));
  });

  it('renders svg artifacts through the same sandboxed iframe as html, titled by the manifest', () => {
    const svgManifest: ArtifactManifest = { version: 1, kind: 'svg', title: 'Logo', entry: 'logo.svg', renderer: 'svg', exports: [] };
    const file: ArtifactFile = { name: 'logo.svg', kind: 'text', content: '<svg><circle r="1"/></svg>', manifest: svgManifest };
    render(<ArtifactView file={file} registry={registry} />);
    const iframe = document.querySelector('iframe');
    expect(iframe?.getAttribute('title')).toBe('Logo');
    expect(iframe?.srcdoc).toContain('<circle r="1"/>');
  });

  it('treats a missing `content` as an empty document for the sandboxed html/svg renderer', () => {
    const file: ArtifactFile = { name: 'index.html', kind: 'html', manifest: htmlManifest };
    render(<ArtifactView file={file} registry={registry} />);
    const iframe = document.querySelector('iframe') as HTMLIFrameElement;
    expect(iframe).toBeInTheDocument();
    // The bare shell is still produced (doctype/body), just with no injected fragment.
    expect(iframe.srcdoc).toContain('<!doctype html>');
    expect(iframe.srcdoc).not.toContain('undefined');
  });

  it('treats a missing `content` as empty markdown rather than rendering the literal string "undefined"', () => {
    const file: ArtifactFile = { name: 'notes.md', kind: 'text', manifest: markdownManifest };
    const { container } = render(<ArtifactView file={file} registry={registry} />);
    expect(container.textContent).not.toContain('undefined');
  });

  it('falls back to the built-in safe-markdown converter when the resolved renderer declares id "markdown" but supplies no renderPartial of its own', () => {
    // A host can register its own renderer under the "markdown" id (e.g. to
    // change canRender/supportsStreaming) without also supplying a
    // renderPartial — ArtifactView must still safely convert the content
    // itself rather than passing raw markdown through unconverted.
    const customRegistry = registry.register({ renderer: {
      id: 'markdown',
      supportsStreaming: false,
      canRender: ({ file }) => file.name.endsWith('.md'),
    } });
    const file: ArtifactFile = { name: 'notes.md', kind: 'text', content: '# Fallback works', manifest: markdownManifest };
    const { container } = render(<ArtifactView file={file} registry={customRegistry} />);
    expect(container.querySelector('h1')).toHaveTextContent('Fallback works');
  });

  it('treats a missing `content` as empty markdown on the built-in-safe-converter fallback path too (no custom renderPartial, no content)', () => {
    // Distinct from the two "missing content" cases above: those both hit a
    // renderer with a `renderPartial` (the default markdown renderer always
    // has one), so they never exercise the `file.content ?? ''` fallback on
    // the *other* branch of that ternary — the one taken when the resolved
    // renderer has no renderPartial of its own.
    const customRegistry = registry.register({ renderer: {
      id: 'markdown',
      supportsStreaming: false,
      canRender: ({ file }) => file.name.endsWith('.md'),
    } });
    const file: ArtifactFile = { name: 'notes.md', kind: 'text', manifest: markdownManifest };
    const { container } = render(<ArtifactView file={file} registry={customRegistry} />);
    expect(container.textContent).not.toContain('undefined');
  });
});
