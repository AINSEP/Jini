import { useDataTableStylesRef } from '../../../features/interactive-ui/table-cell.js';

/** Rendered markdown HTML. Its tables use the shared dashboard-table rules, injected next to it. */
export function MarkdownHtml({ className, html, useDataTableStylesRefHook = useDataTableStylesRef }: {
  className?: string | undefined;
  html: string;
  /** Hook seam for tests; defaults to the real hook. */
  useDataTableStylesRefHook?: typeof useDataTableStylesRef;
}) {
  const stylesRef = useDataTableStylesRefHook();
  // eslint-disable-next-line react/no-danger -- html is produced by renderMarkdownToSafeHtml, which escapes/allow-lists links; see markdown.ts.
  return <div ref={stylesRef} className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}
