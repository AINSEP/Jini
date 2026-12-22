import { Fragment, useEffect, useState } from 'react';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import type { CodeHighlighter } from '../../../../renderers/shiki.js';

export interface CodeWithLinesProps {
  text: string;
  /** Wrap long lines. Default false: two `white-space: pre` blocks (gutter + code). */
  wrap?: boolean;
  /** Grammar name such as `tsx`. Highlighting needs both this and `highlighter`. */
  language?: string | undefined;
  /** Usually `createCodeHighlighter()` from `@jini-ai/ui/renderers`, which needs the optional `shiki` peer. */
  highlighter?: CodeHighlighter | undefined;
  /** Replaces the highlighting hook, for tests. */
  useHighlightedLinesHook?: typeof useHighlightedLines | undefined;
}

/** One HTML string per source line, taken from the highlighter's `<code>` block. */
function highlightedLines({ html, count }: { html: string; count: number }): string[] | undefined {
  const inner = /<code[^>]*>([\s\S]*)<\/code>/.exec(html)?.[1];
  // A token never spans a newline, so each source line is one self-contained fragment.
  const lines = inner?.split('\n');
  // Unexpected markup or an unsupported language ('') stays plain text.
  return lines?.length === count ? lines : undefined;
}

function useHighlightedLines({ text, language, highlighter }: CodeWithLinesProps): string[] | undefined {
  const [result, setResult] = useState<{ text: string; language: string; html: string }>();
  useEffect(() => {
    if (!highlighter || !language) return;
    let stale = false;
    highlighter.highlight({ code: text, lang: language }).then(
      html => { if (!stale) setResult({ text, language, html }); },
      (error: unknown) => {
        createConsoleLogger({ prefix: '[@jini-ai/ui] CodeWithLines:' })
          .warn({ message: `syntax highlighting failed for language ${language}; showing plain text` }, { error });
      },
    );
    return () => { stale = true; };
  }, [text, language, highlighter]);
  // Never show the previous file's colors while the next one is being highlighted.
  if (!highlighter || result?.text !== text || result.language !== language) return undefined;
  return highlightedLines({ html: result.html, count: text.split('\n').length });
}

/**
 * Wrap-safe layout, used only while wrapping is on. The default layout renders the gutter and the
 * code as two independent `white-space: pre` blocks that stay aligned only because neither one
 * wraps — the instant a code line wraps to more than one visual row, every later gutter number
 * drifts out of sync with its line. This lays out one CSS grid row per source line instead
 * (`.jini-code-viewer--wrap`, styled by the host): a wrapped line's row simply grows taller, and
 * its own gutter number grows with it, so nothing downstream can ever desync.
 */
function WrappedCode({ text, highlighted }: { text: string; highlighted: string[] | undefined }) {
  const lines = text.split('\n');
  return (
    <div className="code-viewer jini-code-viewer--wrap">
      {lines.map((line, i) => (
        <Fragment key={i}>
          <span className="jini-code-viewer__line-number" aria-hidden>
            {i + 1}
          </span>
          {highlighted
            ? <span className="jini-code-viewer__line-content" dangerouslySetInnerHTML={{ __html: highlighted[i]! }} />
            : <span className="jini-code-viewer__line-content">{line}</span>}
        </Fragment>
      ))}
    </div>
  );
}

/** Plain text rendered with a line-number gutter; `wrap` switches to one grid row per line. */
/** Highlighted when both `language` and `highlighter` are given. */
export function CodeWithLines({ text, wrap = false, language, highlighter, useHighlightedLinesHook = useHighlightedLines }: CodeWithLinesProps) {
  const highlighted = useHighlightedLinesHook({ text, language, highlighter });
  if (wrap) return <WrappedCode text={text} highlighted={highlighted} />;
  const lines = text.split('\n');
  // Trailing newline produces a phantom empty line — keep gutter aligned.
  const gutter = lines.map((_, i) => `${i + 1}`).join('\n');
  return (
    <pre className="code-viewer">
      <code className="gutter" aria-hidden>
        {gutter}
      </code>
      {highlighted
        ? <code className="lines" dangerouslySetInnerHTML={{ __html: highlighted.join('\n') }} />
        : <code className="lines">{text}</code>}
    </pre>
  );
}
