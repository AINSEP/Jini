---
"@jini-ai/canvas": minor
---

Protect linked component content and referenced handles across tool edits and host HTML
patches. Reset individual property overrides with `design.component.resetProps` and
detach while preserving saved content. Existing snapshots need no migration.

For rich writes, bind the existing scanner with the source analyzer:

```ts
import { createCanvasHtmlPort } from '@jini-ai/canvas';
import { createSourceAnalysis } from '@jini-ai/canvas/adapters/parse5';
import { scanHtmlRegions } from '@jini-ai/vibecoding/html/node';

const html = createCanvasHtmlPort({ scan: scanHtmlRegions, analyze: createSourceAnalysis() });
```
