# @jini-ai/canvas

Opt-in browser editing surfaces. The package root loads without React, the DOM or vendor imports.
This release does not expose commands, board, views or browser capture.

| Import suffix | When to use it | Host peers |
|---|---|---|
| `/sketch-editor` | Inject your own sketch engine | React, Jini UI |
| `/annotation-canvas` | Draw marks over host content and inject capture/submission | React, Jini UI |
| `/html-editor` | Inject the editing engine and source-range parser | React, Jini UI |
| `/adapters/excalidraw` | Use the stock sketch engine or extend it for a host | React, React DOM, Jini UI, Excalidraw |
| `/adapters/grapesjs` | Use the stock HTML editor and bound source helpers | React, Jini UI, GrapesJS, parse5 |

The stock adapters import their peers' CSS. Let the browser bundler resolve vendor assets and keep
any host asset-path configuration. The editor entries do not load the vendor runtimes. The legacy
engine model type names are still available for adapters typed against those peers.

```tsx
import { InteractiveHtmlEditor } from '@jini-ai/canvas/adapters/grapesjs';

<InteractiveHtmlEditor html="<p>Hello</p>" onChange={saveDraft} />;
```

For artifact markup, keep `ArtifactView` in `@jini-ai/ui/renderers` and wrap its output in the
host's annotation overlay.

```tsx
import { AnnotationCanvas } from '@jini-ai/canvas/annotation-canvas';
import { ArtifactView } from '@jini-ai/ui/renderers';

<ArtifactView file={file} registry={registry} slots={{
  wrapContent: content => <AnnotationCanvas active port={capturePort}>{content}</AnnotationCanvas>,
}} />;
```

[API and composition details](docs/spec/api.spec.md)

Historically the UI root documented this boundary as follows. The isolation remains, but the editor
paths are no longer UI exports.

> Heavy editors use dedicated @jini-ai/ui/sketch-editor and
> @jini-ai/ui/html-editor entries so ordinary root imports do not
> load their editor dependencies. See packages/ui/README.md for package scope.
