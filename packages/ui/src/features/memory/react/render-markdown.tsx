// Minimal Markdown → safe HTML renderer for a saved memory entry's preview
// body. OD's real `runtime/markdown.tsx` (2,881 lines) is chat/artifact
// rendering territory, explicitly deferred to `@jini-ai/chat`'s `./react` subpath (formerly
// this package's own `./chat` export, extracted 2026-08-03)/this package's own `./renderers`
// subpath (see `070311a07^:packages/ui/source-map.md` (section "features/memory/")) — this is a
// scoped-down local reimplementation covering just this slice's one need:
// render a memory body's GFM Markdown as read-only preview text. Built on
// `micromark`, already a real dependency of this package (see
// `src/utils/markdown-scroll-sync.ts`). `micromark` escapes raw HTML in the
// input by default (no `allowDangerousHtml`), so this is XSS-safe without
// an extra sanitizer pass.
//
// Now it calls `renderMarkdownToSafeHtml` in its plain layout, so link safety and the table pipe fix
// are shared with the document renderer while this preview keeps its own look.
import { renderMarkdownToSafeHtml } from '../../../renderers/renderers/markdown.js';

export function renderMarkdown(body: string) {
  const html = renderMarkdownToSafeHtml({ markdown: body }, { layout: 'plain' });
  // eslint-disable-next-line react/no-danger -- `html` is micromark's own
  // escaped output (raw HTML in the source is neutralized, not passed
  // through), so this is not an unsanitized-input XSS risk.
  return <div className="jini-memory-markdown-body" dangerouslySetInnerHTML={{ __html: html }} />;
}
