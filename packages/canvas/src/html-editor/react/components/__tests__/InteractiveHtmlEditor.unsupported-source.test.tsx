import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { grapesJsHtmlEditorDependencies, InteractiveHtmlEditor, useInteractiveHtmlEditor } from '../../../../adapters/grapesjs/index.js';
import { EditorSourceError } from '../../../__tests__/fixtures/protected-elements.js';

/**
 * @file A source the visual editor cannot own (here: an unterminated raw `<script>`) must fail closed
 * before GrapesJS is ever initialized: the editor shows the integrity message in place and reports it,
 * rather than mounting a canvas that would rewrite the source on save.
 */
const UNSUPPORTED = '<script>x()';

function HookHarness({ onChange, onSerializationError, useEditorHook = useInteractiveHtmlEditor }: {
  onChange: (html: string) => void;
  onSerializationError: (error: unknown) => void;
  useEditorHook?: typeof useInteractiveHtmlEditor;
}) {
  const { containerRef, sourceError } = useEditorHook({ html: UNSUPPORTED, onChange }, { onSerializationError });
  return <div ref={containerRef}>{sourceError && <p role="alert">{sourceError}</p>}</div>;
}

describe('InteractiveHtmlEditor on a source it cannot edit visually', () => {
  it('shows the integrity message as an alert and reports it to the host', () => {
    const onSerializationError = vi.fn();
    const onChange = vi.fn();
    const { container } = render(<InteractiveHtmlEditor html={UNSUPPORTED} onChange={onChange} onSerializationError={onSerializationError} />);
    expect(screen.getByRole('alert')).toHaveTextContent("Can't edit this source visually. Use HTML.");
    expect(onSerializationError).toHaveBeenCalledTimes(1);
    expect(onSerializationError.mock.calls[0]![0]).toBeInstanceOf(EditorSourceError);
    expect(onChange).not.toHaveBeenCalled();
    expect(container.firstElementChild).toHaveAttribute('class', 'interactive-html-editor');
  });

  it('words the message through the host translator and keeps the host class beside the base class', () => {
    const translate = (text: string) => `[es] ${text}`;
    const { container } = render(<InteractiveHtmlEditor html={UNSUPPORTED} onChange={() => {}} translate={translate} className="host-editor" />);
    expect(screen.getByRole('alert')).toHaveTextContent("[es] Can't edit this source visually. Use HTML.");
    expect(container.firstElementChild).toHaveClass('interactive-html-editor', 'host-editor');
  });

  it('binds the stock source parser for direct calls using object input', () => {
    const onChange = vi.fn();
    const onSerializationError = vi.fn();
    render(<HookHarness onChange={onChange} onSerializationError={onSerializationError} />);
    expect(screen.getByRole('alert')).toHaveTextContent("Can't edit this source visually. Use HTML.");
    expect(onSerializationError).toHaveBeenCalledWith(expect.any(EditorSourceError));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('passes the editor inputs and options through to an injected object-form hook', () => {
    const onChange = vi.fn();
    const translate = vi.fn((text: string) => text);
    const hook = vi.fn(() => ({ containerRef: { current: null }, flush: async () => undefined, sourceError: undefined }));
    render(<InteractiveHtmlEditor html={UNSUPPORTED} onChange={onChange} translate={translate} useInteractiveHtmlEditorHook={hook} />);
    expect(hook).toHaveBeenCalledExactlyOnceWith(
      { html: UNSUPPORTED, onChange, dependencies: grapesJsHtmlEditorDependencies },
      expect.objectContaining({ translate }),
    );
  });
});
