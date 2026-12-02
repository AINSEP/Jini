# @jini-ai/ui/renderers

`renderMarkdownToSafeHtml({ markdown })` converts Markdown to HTML with GFM tables,
code-span pipe escaping, table wrappers, and safe external links.

```ts
import { renderMarkdownToSafeHtml } from '@jini-ai/ui/renderers';

const html = renderMarkdownToSafeHtml({ markdown: '# Summary' });
```

Custom preview chrome is available separately as `PreviewModalShell` from
`@jini-ai/ui/preview-modal-shell`. Supply each view's content through `custom`;
the host owns rendering, loading/error messages and retry actions. The shell
owns its header, view tabs, close/backdrop dismissal and fullscreen stage.

Unused artifact registries, inline HTML sandbox builders, new-tab previews and
preview-specific dictionary providers were retired in w2-161. Their behavior
and restoration paths are recorded in `development/cut-log/w2-161.md`.
