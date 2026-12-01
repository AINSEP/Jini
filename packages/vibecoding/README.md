# @jini-ai/vibecoding

HTML region scanning and byte-preserving edits over host-owned documents. The host supplies
storage, version checks, authorization, slug policy, and decisions about write diagnostics.

| Entry | Runtime | Contents |
| --- | --- | --- |
| `.` or `./html` | universal | Six pure edit and lookup helpers |
| `./html/node` | node | `scanHtmlRegions`, backed by the optional parse5 peer |

```ts
import { scanHtmlRegions } from '@jini-ai/vibecoding/html/node';
import { locateRegion, replaceRegionInner } from '@jini-ai/vibecoding/html';

const scan = scanHtmlRegions({ html });
const found = locateRegion({ scan, handle: 'hero' });
if ('region' in found) {
  const next = replaceRegionInner({ html, region: found.region, fragment: '<h1>Hello</h1>' });
  // Validate and persist next through the host's write path.
}
```

The scanner retains duplicate and legacy handles, marks unsafe boundaries, and reports dropped
source handles and parse errors. Offsets index the untouched input string, including UTF-16
surrogates, BOMs and CRLFs. Comments and literal text bodies do not create phantom regions.

`locateRegion` refuses absent, ambiguous and unsafe regions. `replaceRegionInner` preserves every
byte outside the supplied inner range. `moveRegion` moves a complete element and adjoining
whitespace while refusing self or descendant destinations. `regionHandlesIn` preserves source
order and duplicates; `handlesMadeAmbiguous` identifies newly worsened duplicates.
`untaggedTopLevelSections` proposes heading-based handles using the host's injected slugifier.
Import shared scan and edit types from `@jini-ai/core/contracts/site/html-region-ports`.

The standalone file editor, edit loop, undo history, session tools and React workbench were
retired because neither reference app used them. See `development/cut-log/w2-170.md` in the
repository for the removed surfaces and restoration commands. Existing project files and
private revision state on disk are untouched. Historical specifications and decisions under
`docs/` describe those retired interfaces as well as the scanner's original safety rationale.
