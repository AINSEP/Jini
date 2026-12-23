import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import type { ColorScheme } from '../../core/theme/types.js';
import { documentCodeScheme, subscribeDocumentCodeScheme } from '../../renderers/code-scheme.js';
import type { CodeHighlighter } from '../../renderers/shiki.js';

export interface CodeEditorProps {
  value: string;
  /** Accessible name of the native editor. */
  label: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  wrap?: boolean;
  language?: string;
  /** A trusted HTML highlighter, such as createCodeHighlighter from the renderers subpath. */
  highlighter?: CodeHighlighter;
  scheme?: ColorScheme;
  /** One-based line to select and reveal when this value changes. */
  jumpToLine?: number;
  useHighlightHook?: typeof useHighlight;
  useEditorViewportHook?: typeof useEditorViewport;
}

function noSchemeSubscription() { return () => {}; }
function serverCodeScheme(): ColorScheme { return 'light'; }

function useHighlightScheme({ highlighter, language, scheme: explicitScheme }: CodeEditorProps): ColorScheme {
  const trackDocument = explicitScheme === undefined && !!highlighter && !!language;
  const ambientScheme = useSyncExternalStore(
    trackDocument ? subscribeDocumentCodeScheme : noSchemeSubscription,
    trackDocument ? documentCodeScheme : serverCodeScheme,
    serverCodeScheme,
  );
  return explicitScheme ?? ambientScheme;
}

function useHighlight(props: CodeEditorProps) {
  const { value, highlighter, language } = props;
  const scheme = useHighlightScheme(props);
  const [result, setResult] = useState<{
    value: string; language: string; highlighter: CodeHighlighter; scheme: ColorScheme; lines: string[];
  }>();
  useEffect(() => {
    if (!highlighter || !language) return undefined;
    let active = true;
    const request = { code: value, lang: language };
    async function highlightLines(engine: CodeHighlighter, lang: string) {
      try {
        const html = await engine.highlight(request, { scheme });
        const lines = /<code[^>]*>([\s\S]*)<\/code>/.exec(html)?.[1]?.split('\n');
        if (active && lines) setResult({ value, language: lang, highlighter: engine, scheme, lines });
      } catch {
        // The native editor remains usable if the optional syntax engine fails to load.
      }
    }
    void highlightLines(highlighter, language);
    return () => { active = false; };
  }, [value, highlighter, language, scheme]);
  if (result?.value === value && result.language === language &&
      result.highlighter === highlighter && result.scheme === scheme) return result.lines;
  return undefined;
}

function useEditorViewport() {
  const input = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const sync = useCallback(() => {
    const field = input.current;
    const layer = mirror.current;
    if (!field || !layer) return;
    // Copy the usable width so both layers wrap before the same scrollbar.
    layer.style.setProperty('--jini-ui-editor-width', `${field.clientWidth}px`);
    layer.style.setProperty('--jini-ui-editor-x', `${-field.scrollLeft}px`);
    layer.style.setProperty('--jini-ui-editor-y', `${-field.scrollTop}px`);
  }, []);
  useLayoutEffect(sync);
  useEffect(() => {
    if (!input.current || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(sync);
    observer.observe(input.current);
    return () => observer.disconnect();
  }, [sync]);
  return { input, mirror, sync };
}

function revealLine(field: HTMLTextAreaElement, mirror: HTMLDivElement, line: number) {
  const lines = field.value.split('\n');
  const index = Math.min(lines.length, Math.max(1, Math.trunc(line))) - 1;
  const start = lines.slice(0, index).reduce((offset, text) => offset + text.length + 1, 0);
  const row = mirror.children.item(index) as HTMLElement | null;
  field.focus({ preventScroll: true });
  field.setSelectionRange(start, start + lines[index]!.length);
  field.scrollTop = row?.offsetTop ?? 0;
  field.scrollLeft = 0;
}

function EditorLine({ line, number, html }: { line: string; number: number; html: string | undefined }) {
  return (
    <div className="jini-code-editor__row">
      <span className="jini-code-editor__number">{number}</span>
      <div className="jini-code-editor__clip">
        {html && line
          ? <div className="jini-code-editor__line" dangerouslySetInnerHTML={{ __html: html }} />
          : <div className="jini-code-editor__line">{line || '\u00a0'}</div>}
      </div>
    </div>
  );
}

export function CodeEditor({ useHighlightHook = useHighlight, useEditorViewportHook = useEditorViewport, ...props }: CodeEditorProps) {
  // Textareas normalize newlines. Count and highlight the same text that the browser edits.
  const value = props.value.replace(/\r\n?/g, '\n');
  const { label, onChange, readOnly, wrap, jumpToLine } = props;
  const lines = value.split('\n');
  const highlighted = useHighlightHook({ ...props, value });
  const alignedHighlights = highlighted?.length === lines.length ? highlighted : undefined;
  const { input, mirror, sync } = useEditorViewportHook();
  useEffect(() => {
    if (jumpToLine === undefined || !Number.isFinite(jumpToLine) || !input.current || !mirror.current) return;
    revealLine(input.current, mirror.current, jumpToLine);
    sync();
  }, [jumpToLine, input, mirror, sync]);
  const style = { '--jini-ui-editor-digits': String(lines.length).length } as CSSProperties;
  return (
    <div className="jini-code-editor" data-wrap={wrap || undefined} style={style}>
      <div className="jini-code-editor__mirror" ref={mirror} aria-hidden="true">
        {lines.map((line, i) => <EditorLine key={i} line={line} number={i + 1}
          html={alignedHighlights?.[i]} />)}
      </div>
      <textarea className="jini-code-editor__input" ref={input} aria-label={label} value={value}
        readOnly={readOnly || !onChange} wrap={wrap ? 'soft' : 'off'} spellCheck={false} autoCapitalize="off" autoCorrect="off"
        onChange={event => onChange?.(event.currentTarget.value)} onScroll={sync} />
    </div>
  );
}
