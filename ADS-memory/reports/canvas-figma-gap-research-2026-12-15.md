# Canvas vs Figma: gap research and job queue (2026-12-15)

Scope: `@jini-ai/canvas` (v0.7.12, `packages/canvas`). This is a research report. It changes no code.
The owner has ruled out teams, multiplayer and cloud features, so they are not considered.

How the facts were checked:
- Licenses, star counts and last-push dates come from the GitHub REST API (`gh api repos/...`), read on 2026-12-15.
- Latest versions and their publish dates come from the npm registry (`npm view <pkg> time`).
- Minified and gzipped sizes come from the bundlephobia API, where it had the package.
- Unclear licenses were read from the LICENSE file itself (paper.js, GrapesJS, Konva, kiwi, tldraw) or from the vendor page (GSAP).
- OpenPencil was shallow-cloned into a scratch directory so its package boundaries and dependencies could be read.
- The Excalidraw 0.18.1 and GrapesJS 0.23.x claims come from the `.d.ts` files installed in this repo's `node_modules`.
- Competitor feature claims come from vendor pages and third-party reviews found by web search. Each is marked **(vendor/3rd-party, not independently verified)**. Anything I could not verify is marked **unverified**.

---

## 0. Three facts that change the analysis

1. **A screen in Canvas is real HTML and CSS** (`CanvasScreen.html/css`, `contracts.ts`).
   - The browser already is the layout engine. Flexbox and grid do Figma's auto layout better than any embedded engine.
   - `design.screen.patchElement` already allowlists `display`, `flex-direction`, `flex-wrap`, `gap`, `padding*`, `margin*`, `align-items`, `justify-content` and the sizing properties (`commands/screen.ts:31-41`).
   - So several "Figma gaps" are really missing *semantics and UI* over CSS, not missing engines. Paper.design, Webflow and Onlook make the same bet, and Section 9 treats it as a strength.
2. **The free-drawing layer is Excalidraw**, and Excalidraw has no Bézier path element.
   - It offers `line`/`arrow` polylines with optional roundness, `freedraw`, shapes, `frame`, `image` and `text` (`commands/board.ts:16` `drawingTypes`).
   - It already provides a grid, object snapping *with gap/distance snap lines* (`dist/types/excalidraw/snapping.d.ts`, `objectsSnapModeEnabled`, `gridModeEnabled`/`gridStep`), and `exportToSvg` (`dist/types/excalidraw/index.d.ts:15`).
3. **Two prerequisites are missing from Canvas today.** I verified both with `rg`:
   - **No prototype player.** `stepFlow` (`commands/flow.ts`) is a pure state step. Only `index.ts` and tests use it, and nothing in `packages/` or `examples/` renders a running prototype.
   - **No command that adds or duplicates a screen.** Screens enter through `store.insertBoard` or the host. The registered commands can edit screens but not create them (`registrations.ts:11-32`). Agent "variations" work needs this first.

---

## 1. Summary table: the seven gaps

| # | Gap | Recommendation | Library (if any) | License | Effort |
|---|---|---|---|---|---|
| 1a | Boolean ops (union / subtract / intersect / exclude) | **Adopt paper.js behind `CanvasPathOpsPort`** (`/adapters/paper`) | `paper` 1.0.0-rc.2 | MIT | S–M: ~400–600 LOC (port, adapter, `vector` item, command) |
| 1b | Vector pen tool | **Build ourselves** (SVG overlay editor), using `svgpath` for normalization | `svgpath` (helper only) | MIT | M–L: ~1,000–1,500 LOC |
| 2 | Auto layout (hug/fill, gap, padding) + constraints | **Build ourselves** as a semantic layer over CSS. Optional Taffy adapter only for headless geometry | (optional) `@open-pencil/taffy` | MIT | S–M: ~400–700 LOC |
| 3 | Component variants + properties | **Build ourselves**. It is a data-model change, and no library fits | none (cva pattern as reference) | n/a | M: ~800–1,200 LOC, best split into 2 jobs |
| 4a | SVG export | **Build ourselves** on the existing render port: Excalidraw `exportToSvg` for drawings, plus a foreignObject serializer in `browser-capture`. Optional Satori adapter for headless true-vector output | Excalidraw (already a peer); optional `satori` | MIT; Satori MPL-2.0 (unmodified dependency OK) | S: ~300–450 LOC |
| 4b | SVG import | **Build ourselves**, with a sanitizer behind `CanvasSvgSanitizerPort` and a DOMPurify adapter | `dompurify` | MPL-2.0 OR Apache-2.0 | S: ~300–400 LOC |
| 4c | .fig import | **Adopt `@open-pencil/fig` + `@open-pencil/kiwi` + `@open-pencil/scene-graph` behind `CanvasImportPort`** (Node-only adapter), and build our own SceneGraph→HTML emitter | OpenPencil packages | MIT | L: ~1,500–2,500 LOC, 2–3 jobs; format-drift risk |
| 5 | Prototype transitions + smart animate | **Build ourselves on the native View Transitions API** behind `CanvasTransitionPort` (stable handles become `view-transition-name`). Optional `motion` adapter as fallback | (optional) `motion` | MIT | M: ~700–1,000 LOC including the missing player |
| 6 | Layout grids, rulers, smart guides with distances | **Adopt `@grida/cmath` snap/measure math behind `CanvasSnapPort`** and build rulers and layout-grid overlays ourselves. Turn on Excalidraw's own snapping for the board layer | `@grida/cmath` 0.2.4 | MIT | M: ~700–900 LOC |
| 7 | Dev handoff / inspect | **Build ourselves**: a headless `design.screen.inspect` command, plus a browser panel over `getComputedStyle` | (optional) `culori` for colour formats | MIT | M: ~600–900 LOC |

**Unusable licences found:**
- **tldraw**: its custom licence forbids production use without a paid licence key, enforces it with a watermark, and sends telemetry.
- **GSAP**: the "Standard no-charge" licence is not open source. It has a Prohibited Uses clause against visual no-code animation tools that compete with Webflow, which a prototype-animation builder would be.
- **Webstudio**: AGPL-3.0.
- **`fig-kiwi`**: no licence.
- **`openfig-core`**: npm says MIT, but the GitHub repo has no licence file. Treat it as ambiguous.

**MPL-2.0, acceptable as unmodified dependencies:** Penpot and `@penpot/library`, Satori, axe-core.

**Clipper2's Boost licence (BSL-1.0)** is permissive and OSI-approved but not on the owner's list. The owner should confirm it if Clipper2 is ever adopted. My recommendations do not need it.

---

## 2. Gap 1: vector pen tool and boolean shape operations

### What we have
- Excalidraw gives `line`/`arrow` polylines (point editing, optional rounded corners) and `freedraw`.
- There is no cubic Bézier path element, no anchor/handle editing and no boolean ops.
- Canvas board items are `'image' | 'note' | 'arrow' | 'box'` (`contracts.ts:CanvasBoardItem`), so a vector needs a new item kind.
- GrapesJS edits HTML, and inline `<svg>` passes through it untouched. That makes a screen a natural home for vectors.

### Candidates

| Library | License | Maintained (verified) | Weight | Headless? | Fit notes |
|---|---|---|---|---|---|
| **paper.js** (`paper`) | MIT (LICENSE.txt read) | 15.3K★. Revived in late 2026: 0.14→0.17 in Oct–Nov, 1.0.0-rc.1 on 2026-12-04, rc.2 on 2026-12-10. Daily commits on 2026-12-14 | 337 KB min / 119 KB gz (0.17). 1.0-rc ESM is 6.9 MB unpacked, with only `acorn` as a dependency | Geometry runs without a DOM. In 0.17 `jsdom`/`canvas` were optional browser-field stubs, and in 1.0-rc they are not dependencies at all. **Node boolean ops still need a 10-line spike** | The only maintained JS library with **curve-exact** booleans on Béziers (`unite/subtract/intersect/exclude/divide`). Input and output is SVG `d` via `pathData`. Clean adapter |
| `paperjs-offset` | MIT | 123★, 2.2.2 on 2026-10-16 | 1.4 MB unpacked | as paper | Stroke/offset outline on top of paper |
| `clipper2-ts` | BSL-1.0 | 45★, 3.0.0 on 2026-12-02. Upstream C++ Clipper2 moved from `AngusJohnson/Clipper2` (archived) to `PolyClipping/Clipper2` (active, 2026-12-14) | 108 KB / 30 KB gz | yes, pure TS | Polygons only, so curves must be flattened first and Béziers are lost. Best-in-class offsetting. Fits "outline stroke", not Figma-style booleans |
| `clipper2-wasm` | BSL-1.0 | 112★, 0.4.0 on 2026-05-18 | ~1.2 MB unpacked | yes (WASM) | As above, faster, with WASM loading cost |
| `martinez-polygon-clipping` | MIT | 778★, 0.9.1 on 2026-11-08 | 19 KB / 6 KB gz | yes | Polygons only |
| `polygon-clipping` | MIT | 646★, last release 0.15.7 on **2023-12-18** (stale) | 27 KB / 9 KB gz | yes | Polygons only. Stale |
| `polyclip-ts` | MIT | 48★, 0.16.8 on 2024-12-17 | — | yes | Polygons only |
| `polybooljs` | MIT | 619★, 1.2.2 on 2024-03-18 | 13 KB / 4 KB gz | yes | Polygons only |
| `canvaskit-wasm` (Skia PathOps) | BSD-3-Clause | Skia 11K★, 0.42.0 on 2026-08-18 | 25 MB unpacked | yes (WASM) | Exact PathOps. OpenPencil uses this (its `core/src/io/formats/svg/boolean/combine.ts` imports `getCanvasKit`). Too heavy unless Canvas also adopts a CanvasKit renderer |
| `pathkit-wasm` | BSD-3-Clause | 1.0.0 on 2022-02-03 (stale) | 371 KB | yes | Skia PathOps only. Abandoned |
| `svgpath` | MIT | 573★, 2.7.2 on 2026-12-10 | 13 KB / 5 KB gz | yes | Parse, normalize, absolutize and transform `d`. Use under the pen tool |
| `svg-path-commander` | MIT | 309★, 2.4.3 on 2026-12-06 | 2.2 MB unpacked | yes | Heavier alternative to svgpath |
| `bezier-js` | MIT | 1.9K★, 6.1.4 on 2023-07-16 | 20 KB / 8 KB gz | yes | Split, project and hit-test helpers for the pen tool |
| Graphite (`path-bool` crate) | Apache-2.0 (repo) | Graphite 28K★, active | n/a | Rust | **Unverified** as a published JS/WASM package. Reference only |

### How it fits behind a port

```ts
// src/vector/ports.ts (core, vendor-free)
export interface CanvasVectorPath { readonly d: string; readonly fillRule: 'nonzero' | 'evenodd' }
export interface CanvasPathOpsPort {
  combine(required: { readonly op: 'union' | 'subtract' | 'intersect' | 'exclude';
                      readonly paths: readonly CanvasVectorPath[] }): CanvasVectorPath;
  outlineStroke?(required: { readonly path: CanvasVectorPath; readonly width: number;
                             readonly join: 'miter' | 'round' | 'bevel' }): CanvasVectorPath;
}
```

The `/adapters/paper` adapter builds `new paper.CompoundPath(d)` for each input, reduces them with `unite/subtract/…`, and returns `.pathData`. It stays synchronous and headless, so agents can call it from the daemon.

**Overlap:** Excalidraw cannot render arbitrary `d`. A vector item therefore renders on the board either as an SVG data-URL `image` element or through `BoardDocumentPort.renderImage`. Inside a screen it is simply inline `<svg>`. GrapesJS will not edit it, but does not break it.

### Verdict
- **Booleans:** adopt paper.js behind `CanvasPathOpsPort`.
- **Pen tool:** build it ourselves. No permissive, maintained, framework-neutral pen-tool editor exists. Suika (MIT, 981★) and OpenPencil (MIT) have pen tools tied to their own scene graphs, and are worth reading as reference.
- **Size:** about 1,000–1,500 LOC for anchors, Bézier handles, close/open, node selection, and alt-drag to break tangents. It goes in a new `src/vector-editor/` React entry.

---

## 3. Gap 2: auto layout and resize constraints

### What we have
- Screens are CSS, and the layout allowlist already covers flex direction, wrap, gap, padding, align and justify (`commands/screen.ts:31-41`).
- **Missing:** child sizing (`flex: 1 1 0`, `align-self`, `width: fit-content`), absolute children (`position`, `inset`), constraints (left/right/center/scale map to `left`/`right`/`%`/`transform`), and grid templates.
- **Missing:** the Figma vocabulary (hug/fill/fixed) that agents and users expect.
- GrapesJS's Style Manager already offers a flex sector (verified: `StyleManager` in its `index.d.ts`).
- Excalidraw frames do not lay out their children.

### Candidates

| Library | License | Maintained | Weight | Headless? | Notes |
|---|---|---|---|---|---|
| **Taffy** (Rust; flexbox, grid, block) | MIT | 3.9K★, v0.16.1 on 2026-11-30 | JS via `@open-pencil/taffy` 0.18.0 (MIT, 281 KB unpacked, active, a batched whole-tree API). Alternatives: `taffy-layout` (MIT, 25★, 4.1.1 on 2026-12-01) and `@taffyjs/wasm` (MIT, 9★) | yes (WASM) | Supports CSS Grid as well as flexbox. Text leaves need a measure callback, which means fonts |
| **Yoga** | MIT | 19K★, repo active (pushed 2026-12-10), but the last npm release is **3.2.1 on 2024-12-13** | 124 KB / 51 KB gz | yes (WASM/asm) | Flexbox only. Satori embeds it |
| `@lume/kiwi` (Cassowary) | BSD-3-Clause | 214★, 0.4.4 on 2024-09-17. The original `kiwi.js` is archived | 12 KB / 4 KB gz | yes | General constraint solver. Overkill, because CSS already expresses Figma constraints |

### Port (optional; only needed for geometry without a browser)

```ts
export interface CanvasLayoutPort {
  measure(required: { readonly screen: CanvasScreen },
          optional?: { readonly signal?: CanvasSignal }): Promise<ReadonlyMap<string, CanvasBox>>; // by handle
}
```

The first implementation should be the existing `adapters/browser-capture`. It already renders a screen offline, so it can return `getBoundingClientRect` per `data-agent-element`. A Taffy adapter is only worth it for headless SVG/.fig pipelines, and needs a font-measuring callback.

### Verdict
**Build ourselves.** Add `design.screen.setLayout`, which takes `{ handle, mode: 'stack'|'grid'|'none', direction, gap, padding, align, wrap }` and `{ child sizing: 'hug'|'fill'|'fixed' }`, plus `design.screen.setConstraints`. Both compile to allowlisted CSS through the existing `patchInlineStyle`. About 400–700 LOC. Do not embed an engine for screens.

---

## 4. Gap 3: component variants and component properties

### What we have
`CanvasComponent` is `{ id, text }`, and `CanvasInstance` carries one text `override` (`contracts.ts`, `commands/component.ts`). Linked components are therefore text-only.

### Candidates
- **No library models this.** Variants and properties are a document-model concern.
- **References (not dependencies):**
  - Figma component properties: boolean, text, instance-swap, variant.
  - Penpot variants (MPL-2.0, Clojure; reference only).
  - OpenPencil "component sets" and variant switching (MIT; the README lists it).
  - Sketch "component variants" (vendor page; not independently verified).
- `class-variance-authority` (Apache-2.0, 6.9K★, 0.7.1 on 2024-11-26, about 1 KB) shows the "variant → class list" mapping. It is trivial to do in-house, so it is not worth a dependency.

### Shape (no external port; it extends the contracts)

```ts
interface CanvasComponentProperty { name: string; type: 'text' | 'boolean' | 'variant' | 'swap';
  default: string | boolean; options?: readonly string[] }
interface CanvasComponent { id: string; text: string /* legacy */; html?: string;
  properties?: readonly CanvasComponentProperty[];
  variants?: readonly { key: Readonly<Record<string, string>>; html: string }[] }
interface CanvasInstance { /* existing */ props?: Readonly<Record<string, string | boolean>> }
```

Materialization chooses the variant whose `key` matches the instance's variant props. It then fills `data-prop="name"` slots (escaped text), toggles boolean slots (`hidden`), and resolves `swap` to another component. All of this happens through `CanvasHtmlPort` source ranges, as `materialize` does today.

### Verdict
**Build ourselves.** About 800–1,200 LOC including tests. Split it into two jobs: (a) HTML components plus text/boolean properties, then (b) variants and instance-swap. Old snapshots stay valid because the new fields are optional. Snapshots are stored as text JSON (`sql/migrations.ts`), so no migration is needed.

---

## 5. Gap 4: SVG export; SVG and .fig import

### 5a. SVG export

| Option | License | Maintained | Weight | Headless? | Notes |
|---|---|---|---|---|---|
| Excalidraw `exportToSvg` | MIT | 137K★, 0.18.1 (npm 2026-04-20) | already a peer | DOM | **Already covers the drawing layer.** The sketch port only exposes `exportToBlob` today (`sketch-editor/ports.ts`) |
| `html-to-image` `toSvg` | MIT | 7.3K★, last release 1.11.13 on 2025-02-14 (repo pushed 2026-12-15) | 13 KB / 5 KB gz | DOM | foreignObject SVG: faithful in browsers, but text and boxes are *not* editable vectors in Illustrator or Figma |
| Own foreignObject serializer | — | — | ~150 LOC | DOM | `browser-capture` already inlines images (`embedded-images.ts`) and computes geometry. Reuse that rather than adding a dependency |
| **Satori** | MPL-2.0 | 14.3K★, 0.65.0 on 2026-12-13 | 2.0 MB min / 821 KB gz (embeds Yoga) | **yes** | True vector SVG with text as paths, from an HTML/JSX subset (flexbox, limited CSS). Needs font bytes. Good for a headless agent path |
| `dom-to-svg` | MIT | 441★, last release **2021-07-03** (stale) | 326 KB unpacked | DOM | True SVG from the DOM. Stale |
| `svgo` | MIT | 22.9K★, 4.1.0 on 2026-08-24 | 611 KB / 189 KB gz | yes | Post-optimization and stripping (Node side) |

**Port:** widen the existing contract rather than adding one. Set `CanvasRenderPort.render({ format: 'png' | 'pdf' | 'svg' })`, add `'image/svg+xml'` to `CanvasMime`, and register `design.export.svg`.

**Verdict:** build it. Use the foreignObject serializer in `browser-capture` for screens and `exportToSvg` for drawings. Add `/adapters/satori` later if headless vector output is wanted. About 300–450 LOC.

### 5b. SVG import
- Screens are HTML, so a sanitized `<svg>` can be inserted into a screen directly, or placed on the board as an `image` item. Excalidraw accepts SVG images.
- Sanitizing is the real work: SVG can carry `<script>`, `on*` handlers, `<foreignObject>` and external `href`s. Use DOMPurify (MPL-2.0 OR Apache-2.0, 3.5.1 on 2026-12-02) with the SVG profile, behind `CanvasSvgSanitizerPort { sanitize(svg: string): string }`. A Node host can bind DOMPurify with jsdom, or a strict allowlist built on `svgo`.
- `svg-to-excalidraw` (MIT, 190★, last release 2021) is stale and lossy. Skip it.
- **Verdict:** build it, ~300–400 LOC.

### 5c. .fig import

| Option | License | Maintained | Notes |
|---|---|---|---|
| **`@open-pencil/fig` + `@open-pencil/kiwi` + `@open-pencil/scene-graph`** | MIT (all three; Taffy and canvaskit sub-packages are MIT and BSD-3) | OpenPencil: 10.7K★, created 2026-02-27, 0.18.0 on 2026-12-06, 0.19 beta in the repo, commits daily | Full `.fig` archive parse/write (`parseFigBuffer`, `writeFigArchive`), NodeChange→SceneGraph conversion, and instance/override evaluation. `fig` depends on `fflate`, `valibot`, `@noble/hashes`, `es-toolkit`. `kiwi` adds `@hpcc-js/wasm-zstd`. Unpacked sizes: 2.7 MB, 0.7 MB and 5.1 MB. **Headless (Node)** |
| `kiwi-schema` (evanw) | MIT | 889★, 0.5.0 on 2023-08-11 | Low level: decode the kiwi binary only. Every node-type mapping would be ours |
| `openfig-core` | npm says MIT; **GitHub repo has no licence file** | 24★, 0.4.1 on 2026-08-01 | Ambiguous licence and tiny. Avoid |
| `fig-kiwi` | **no licence** | 0.0.1, 2022 | Unusable |
| `@pairdraw/fig` | MIT | 6★, repo created 2026-11-01 | Too young |
| `fig2sketch` (Sketch's official converter) | MIT | 173★, active | Python, not JS. Usable only as a subprocess |
| Penpot Figma exporter plugin | MPL-2.0 | 469★ | Runs *inside Figma* (cloud). Out of scope |
| Grida `io-figma` | Apache-2.0 repo | — | The package is `private: true`, so it is not published. Reference only |

**Port:**

```ts
export interface CanvasImportPort {
  import(required: { readonly bytes: Uint8Array; readonly format: 'fig' | 'svg' },
         optional?: { readonly signal?: CanvasSignal }): Promise<{
    readonly screens: readonly CanvasScreen[]; readonly components: readonly CanvasComponent[];
    readonly tokens: readonly CanvasToken[]; readonly warnings: readonly string[] }>;
}
```

The Node-only adapter `/adapters/openpencil-fig` parses with OpenPencil and emits **our own HTML** for a subset:
- frames with auto layout become flex `div`s
- text, rectangle and ellipse
- vectors become inline SVG
- images become asset refs
- variables become tokens

Do not use `@open-pencil/core` for this. It pulls CanvasKit, harfbuzz, pptxgenjs, tailwind and more.

**Risks:**
- `.fig` is an undocumented proprietary format that changes without notice. OpenPencil absorbs that churn, which is the main reason to adopt it rather than build on `kiwi-schema`.
- Reverse-engineered interop is generally lawful, but have the owner sign off on shipping it.

**Verdict:** adopt the OpenPencil packages and build the emitter. Effort is L (1,500–2,500 LOC, 2–3 jobs). Queue it after the cheaper work.

**Penpot interop (optional, low priority):** `@penpot/library` (MPL-2.0, 1.3.0 on 2026-11-06, 10 MB unpacked) builds `.penpot` files programmatically. It would make an "export to Penpot" adapter possible.

---

## 6. Gap 5: prototype transitions and animation (smart animate)

### What we have
- `CanvasHotspot` has `action: 'navigate'|'back'|'overlay'` and no transition.
- `stepFlow` is data-only, and **no player renders a running prototype** (Section 0).

### Candidates

| Option | License | Maintained | Weight | Headless? | Notes |
|---|---|---|---|---|---|
| **View Transitions API** (`document.startViewTransition`) | platform | MDN: Baseline 2025 "Newly available" (since October 2025). Exact per-browser versions were not checked, so **unverified**. The Electron desktop host is Chromium | 0 KB | DOM | **Smart animate for free:** give matching elements the same `view-transition-name` (our stable `data-agent-element` handle), and the browser morphs position, size and opacity between screens. Dissolve, slide and push are CSS on `::view-transition-old/new` |
| **Motion** (`motion`, ex-Framer Motion) | MIT | 36.7K★, 15.0.3 on 2026-12-15 | full 201 KB / 70 KB gz. Tree-shakes; vanilla `animate()` is far smaller | DOM | Fallback FLIP and spring easing where View Transitions are unavailable. Its React `layoutId` is the classic shared-element smart animate |
| anime.js | MIT | 75.9K★, 5.0.1 on 2026-12-08 | 128 KB / 45 KB gz | DOM | Timeline alternative |
| **GSAP** | **"Standard no-charge" licence (not open source)** | 3.15.1 on 2026-11-04 | — | — | **Unusable.** The licence's Prohibited Uses cover visual no-code animation tools that compete with Webflow's animation builder, and Webflow can terminate. Use needs written consent |
| `@formkit/auto-animate` | MIT | 14K★, 0.11.0 on 2026-11-23 | 10 KB / 4 KB gz | DOM | Only list add/remove animation |
| `flubber` | MIT | 7K★, last release **2018** | 51 KB / 18 KB gz | yes | Shape morphing. Stale |
| `lottie-web` / `@lottiefiles/dotlottie-web` | MIT | lottie-web 5.13.0 (2025-05); dotlottie-web 0.84.0 (2026-12-15) | large | DOM | Playback/export of Lottie only. Not a prototype engine |

### Port

```ts
export interface CanvasTransition { readonly kind: 'instant' | 'dissolve' | 'slide' | 'push' | 'smart';
  readonly direction?: 'left' | 'right' | 'up' | 'down'; readonly durationMs: number;
  readonly easing: 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'spring' }
export interface CanvasTransitionPort {
  run(required: { readonly from: HTMLElement; readonly to: HTMLElement; readonly transition: CanvasTransition;
                  readonly matchAttribute: 'data-agent-element' },
      optional?: { readonly signal?: AbortSignal }): Promise<void>;
}
```

The default implementation uses View Transitions with no dependency. An optional `/adapters/motion` covers the fallback.

**Overlap:** Excalidraw and GrapesJS do not cover this. GrapesJS does not animate between pages.

### Verdict
**Build ourselves on View Transitions.** First build the missing player: a `/prototype` entry with `PrototypePlayer` that renders the current screen through `BoardDocumentPort.resolveDocument` and steps with `stepFlow`. Then add `transition` to `CanvasHotspot`. About 700–1,000 LOC.

Also: a Figma "after delay" trigger (`trigger: 'click' | 'hover' | 'after-delay'`) is a small extension of `CanvasHotspot`.

---

## 7. Gap 6: layout grids, rulers, smart guides with distances

### What we have
- **Board layer (Excalidraw):** grid, object snapping, and gap snap lines that show equal-spacing distances are built in. The adapter only needs `initialAppState: { objectsSnapModeEnabled: true, gridModeEnabled }`, and `createExcalidrawBoardScene` already accepts `initialAppState`.
- **HTML editor (GrapesJS):** in absolute drag mode it draws guides (`guidesInfo`, `showOffsets` in its `index.d.ts`).
- **Missing:** rulers; column/row layout grids on screens; and alt-hover "distance to sibling/parent" measurement inside screens.

### Candidates

| Library | License | Maintained | Weight | Headless? | Notes |
|---|---|---|---|---|---|
| **`@grida/cmath`** | MIT (LICENSE read; Grida monorepo is Apache-2.0) | Grida 2.7K★, repo active 2026-12-15. cmath 0.2.4 on 2026-11-17 | 618 KB unpacked, no dependencies | **yes, pure math** | `_snap.ts`: 9-point object snapping, spacing/distribution snapping, guide snapping, point snapping. `_measurement.ts`: `measure()` and guide/auxiliary distance lines. Exactly Figma's smart-guide maths |
| `@grida/ruler` | MIT | 0.0.1 (very young) | 52 KB unpacked, no dependencies | canvas element | Infinite-canvas ruler with ranges and marks. Usable, but young. Building our own is ~150 LOC |
| `@grida/hud` | MIT | 0.4.0 (2026-06-23), self-described v0.x with no compatibility guarantees | 1 MB | canvas | Full HUD (handles, snap guides, measurement). Too coupled and unstable |
| `moveable` / `react-moveable` | MIT | 10.8K★, last release **2023-12-03** | 236 KB / 76 KB gz | DOM | Has snapping and distance digits, but stale and heavy |
| `@scena/ruler`, `@scena/guides` | MIT | last releases **2023** | 25 KB / 9 KB gz | DOM | Stale |
| `interactjs` | MIT | 12.9K★, 1.10.29 on 2026-11-22 | 1.4 MB unpacked | DOM | Snapping only, no distance overlay |
| `grapesjs-rulers` | MIT | 1.0.8, last 2022 | — | DOM | Stale |

### Port

```ts
export interface CanvasSnapPort {
  snap(required: { readonly moving: CanvasBox; readonly anchors: readonly CanvasBox[];
                   readonly guides?: { readonly x: readonly number[]; readonly y: readonly number[] };
                   readonly threshold: number }): { readonly delta: readonly [number, number];
                   readonly lines: readonly CanvasGuideLine[] /* with distance labels */ };
  measure(required: { readonly a: CanvasBox; readonly b: CanvasBox }): readonly CanvasGuideLine[];
}
```

The default adapter `/adapters/grida-snap` wraps `@grida/cmath`. The core stays vendor-free. Layout grids are data on the screen: `CanvasScreen.grids?: { type: 'columns'|'rows'|'square'; count; gutter; margin; size; color }[]`. They render as an overlay with CSS `repeating-linear-gradient`, with no dependency.

### Verdict
**Adopt `@grida/cmath` behind `CanvasSnapPort`; build rulers and grids.** About 700–900 LOC. If owner policy prefers it, vendoring the two MIT files with attribution is also fine.

---

## 8. Gap 7: developer handoff / inspect

### What we have
- GrapesJS's code viewer (`export-template`) and Style Manager give a raw HTML/CSS dump inside the HTML editor.
- There is no per-element inspect: no computed box model, no spacing to neighbours, and no token reverse-lookup.

### Building blocks (no single library does this)
- **Computed values:** `getComputedStyle` on the iframe element found by `[data-agent-element=handle]`, available in the browser.
- **Colour formats:** `culori` (MIT, 1.3K★, 4.0.2 on 2025-06-27, 61 KB / 22 KB gz).
- **Spacing to parent and siblings:** `@grida/cmath` `measure()`, shared with Gap 6.
- **Tokens:** reverse-map values to `board.tokens` (exact `var(--x)` references in the source, plus value equality as "probable token").
- **Token output:** Style Dictionary (Apache-2.0, 4.9K★, 5.8.0 on 2026-11-03) for CSS, JS and DTCG formats. Optional.
- **Code snippets:** CSS for the element. A Tailwind class translation would need an adapter. OpenPencil's `@open-pencil/dom-css` (MIT) does Tailwind but pulls in `tailwindcss` itself, so leave it optional.
- **Reference UIs:** Penpot's Inspect tab (MPL-2.0) and Sketch's "all-new Inspector" (vendor page, not independently verified).

### Port

```ts
export interface CanvasInspectPort { // browser adapter: computed styles of a rendered screen
  computed(required: { readonly screenId: string; readonly handle: string }):
    Promise<{ readonly box: CanvasBox; readonly styles: Readonly<Record<string, string>> }>;
}
```

The headless `design.screen.inspect` command returns:
- inline declarations, parsed with the existing `inline-style.ts` tokenizer
- token references and probable tokens
- the element's handle path
- `computed` and `box` when the host binds `CanvasInspectPort` (for example through `browser-capture`)

### Verdict
**Build ourselves.** About 600–900 LOC. It is high value for agents, which today must read raw HTML to learn what an element looks like.

---

## 9. Engines that would *replace* rather than extend

These permissive scene engines could back a second `BoardScenePort` if the owner ever wants a precise, Figma-like surface instead of Excalidraw's sketch aesthetic. None is needed to close the seven gaps.

| Engine | License | Maintained | Notes |
|---|---|---|---|
| Konva | MIT (LICENSE read) | 15.2K★, 10.14.0 on 2026-12-09 | Canvas 2D scene graph, transformer, snapping hooks |
| Fabric.js | MIT | 31.6K★, 7.4.0 on 2026-05-18 | SVG import/export, path objects |
| Leafer UI | MIT | 4.5K★, 2.3.5 on 2026-12-08 | Design-editor-oriented engine with an editor plugin |
| PixiJS | MIT | 49K★, 8.23.0 | WebGL. Overkill |
| Suika | MIT | 981★ | Small Figma-like editor. Reference for the pen tool and boolean UI |
| **OpenPencil** | MIT | 10.7K★, very active | Whole Figma-compatible editor on CanvasKit plus Taffy, with MCP and 100+ AI tools. Its UI SDK is **Vue**, so it does not fit Canvas's React entries, but its headless packages (`fig`, `kiwi`, `scene-graph`, `taffy`) are modular and reusable |
| Grida | Apache-2.0 | 2.7K★, active | Rust/WASM canvas. Its small MIT packages (`cmath`, `ruler`) are reusable |
| Penpot | MPL-2.0 | 63.5K★, 2.20.0 on 2026-12-09 | Clojure/ClojureScript app, not embeddable as a library. Reference plus `@penpot/library` |
| tldraw | **tldraw licence (unusable)** | 51.9K★, 5.7.0 | No production use without a licence key. Watermark and telemetry enforcement |

---

## 10. Task 2: the wider field

### Who does what (2026)

These are vendor claims and third-party reviews unless noted otherwise.

- **Penpot** (MPL-2.0, verified):
  - self-hostable, with CSS flex/grid layout and an inspect/code tab
  - design tokens (2.14 added token groups and a plugin-API token surface)
  - an official MCP server (2.15, now in the main repo)
  - variants (beta threads in 2026; stable date **unverified**)
- **Framer:**
  - Framer 3.0 (June 2026) added in-canvas Agents (pages, breakpoints, code components, CMS, SEO and a11y audits) and Branching
  - CMS with components inside CMS content (Feb 2026)
  - code components
- **Sketch:** a local MCP server at `localhost:31126`, off by default and Mac-only (sketch.com docs); a new Inspector; component variants.
- **Lunacy:** a native offline editor on Windows, macOS and Linux. Its AI is utility-only (background removal, upscaling, avatars).
- **Plasmic** (MIT, verified):
  - visual builder over *your registered React code components*
  - data queries, stateful interactions, and codegen into your repo
- **Webflow:** real HTML/CSS, CMS-bound pages, breakpoints, interactions (GSAP-backed).
- **Webstudio:** AGPL-3.0 (verified), so reference only.
- **Onlook** (Apache-2.0, verified; 28K★): edits a running Next.js plus Tailwind app visually and writes the changes back to code; AI chat panel.
- **tldraw:** "make real" (sketch to working HTML) and agent starter kits. The licence makes it unusable.
- **Excalidraw+:** a cloud tier, out of scope.
- **Uizard:** Autodesigner 2.0 (text to multi-screen), sketch-to-design and screenshot-to-design. Owned by Miro; whether it is still developed is disputed.
- **v0 (Vercel):** generates shadcn/React. "Design mode" selects elements in the live preview and writes style edits back to source.
- **Stitch (Google; Galileo AI lineage):**
  - prompt to UI, plus an AI-native infinite canvas since March 2026
  - export to Figma and code
  - MCP into Antigravity
- **Visily:** screenshot-to-editable-wireframe, plus a Chrome capture extension. Cloud.
- **Notable in 2026:**
  - **Paper** (paper.design): the canvas is HTML/CSS, with a local MCP for Claude Code, Codex and Cursor, React export, and "three directions" agent exploration.
  - **Pencil** (pencil.dev): design inside the IDE. `.pen` JSON files live in git, and a bidirectional local MCP is listed in the Thoughtworks Radar.
  - **OpenPencil** (MIT): opens `.fig`, `.pen` and `.sketch`; 100+ AI tools; MCP; lint, analyse and token extraction; "working controls" (Reka UI behaviours, live); JSX/Tailwind/Storybook export.
  - **Grida** (Apache-2.0).
  - **Puck** (MIT, 13.9K★): visual editor over real React components.

### Features Figma lacks that suit an agent-driven, local-first canvas

| # | Feature (who has it) | Open-source building blocks | Value for Jini |
|---|---|---|---|
| F1 | **Canvas is real HTML/CSS; agents edit it via MCP** (Paper, Pencil, Webflow, Onlook) | Jini **already has this**: HTML screens, stable handles, and `design.*` tools through the ToolExecutor. Exposure via `@jini-ai/mcp` exists engine-wide | Very high, and already a differentiator. Keep the "screen = HTML" bet |
| F2 | **Explore N directions / variations in-canvas** (Paper "three directions", Stitch, Framer Agents, Uizard Autodesigner) | No library needed: duplicate-screen and fork commands, plus checkpoints, which already exist | **Very high, low cost.** Blocked by the missing `design.screen.create/duplicate` (Section 0) |
| F3 | **Design with real components from a registry** (Plasmic code components, Framer code components, Puck, v0/shadcn, OpenPencil working controls) | Jini's A2UI catalog (`/views`, `createCanvasCatalog`) already holds registered components. Puck (MIT) and Plasmic (MIT) are references | High. Bridge board screens and A2UI pages: allow `<jini-component name=… props=…>` placeholders in a screen, rendered through the host's A2UI renderer |
| F4 | **Edit real code visually** (Onlook, v0 design mode, Builder.io; LocatorJS, react-grab) | `@locator/runtime` (MIT, 2.0.0 on 2026-11-01), `react-grab` (MIT, 7.8K★), `oxc-parser`/`@babel/parser` (MIT) for JSX source ranges. Onlook (Apache-2.0) as reference. Jini already has `parse5` source ranges and `source-splice` for HTML | High but large. Extend `CanvasHtmlPort` to a JSX source-range adapter. Best done in `@jini-ai/vibecoding`, with Canvas consuming a port |
| F5 | **Responsive breakpoints per screen** (Framer, Webflow, Penpot via CSS) | GrapesJS DeviceManager/`mediaCondition` (in our installed d.ts). Native CSS `@container`/`@media` | High. `viewportWidth` exists. Add `breakpoints[]` and breakpoint-scoped style patches |
| F6 | **Data-bound designs (CMS / fixtures, repeaters)** (Framer CMS, Webflow CMS, Plasmic data queries) | A2UI data model already in Canvas pages. No library needed | Medium-high. Add `data-repeat`/`data-bind` on screens with fixture data, as A2UI preview already does |
| F7 | **Interactions with real state** (Framer code components, Plasmic state, OpenPencil working controls, ProtoPie) | XState (MIT, 30.7K★, 5.33.5 on 2026-12-06). A2UI actions | Medium. Prototype state variables (`set var`, conditional hotspot) are the cheap 80% |
| F8 | **Screenshot or URL to editable design** (Uizard, Visily, OpenPencil `import https://…`, Stitch) | A vision-capable agent writes HTML screens. `browser-capture` already rasterizes for comparison | High, with no library. It is an agent skill plus "create screen", so it depends on F2's command |
| F9 | **Design lint: a11y, contrast, token drift, naming** (OpenPencil lint/analyze, Framer audits) | axe-core (MPL-2.0, 4.14.1 on 2026-11-16) in the browser; culori for WCAG contrast; token reverse-map from Gap 7 | High for agents: it gives them a cheap self-check loop |
| F10 | **Local-first file in git** (Pencil `.pen` JSON, Lunacy offline, Sketch local) | `CanvasSnapshot` is already plain JSON. Add `exportBoardFile`/`importBoardFile` with schema validation | Medium-high, and cheap. It enables PR review of designs |
| F11 | **Visual diff between revisions** (Framer Branching, Penpot history) | `pixelmatch` (ISC, 8.0.0 on 2026-10-06) over the two PNG captures. `design.checkpoint.diff` already gives the ID-level diff | Medium. Good for agent self-review |
| F12 | **Diagram import (Mermaid)** (OpenPencil mermaid/drawio) | `@excalidraw/mermaid-to-excalidraw` (MIT, 3.6.0 on 2026-11-04) fits the existing Excalidraw adapter | Low-medium |
| F13 | **Token export to code (DTCG, CSS, TS)** (Penpot tokens, OpenPencil `variables`) | Style Dictionary (Apache-2.0) | Medium |
| F14 | **Image vectorization, AI image fill** (OpenPencil via Recraft/fal) | Cloud models only | Low. Cloud dependency conflicts with local-first |

---

## 11. Ranked queue: the 10 best Savant-sized jobs

Rules for every job:
- Stay inside `packages/canvas` unless stated.
- Each new adapter subpath needs entries in `package.json` `exports`, `jini.entries`, `jini.optionalPeerEntries`/`optionalPeers` and `jini.isolation`, plus a README table row. `pnpm guard` must stay green.
- Checks are **tsrs** (`cd packages/canvas && pnpm exec tsrs -p tsconfig.json --noEmit`), **oxlint**, and single test files. Never run `tsc` or a build locally; CI runs those.
- Every new snapshot field is optional, so stored JSON snapshots keep loading.

Ranking is value to agent-driven design, divided by cost, then ordered by dependency.

**1. Inspect command and panel (Gap 7).**
- **Headless command:**
  - Add `design.screen.inspect` in a new `src/commands/inspect.ts`. Given `{ boardId, screenId, handle }`, it returns the element's parsed inline declarations (reusing the tokenizer in `commands/inline-style.ts`).
  - It also returns exact `var(--token)` references resolved against `board.tokens`, plus "probable tokens" (values equal to a token value), the handle's ancestor handle path, and any linked component instance.
  - Wire it in `command-dispatch.ts` and `registrations.ts` (read-only list, like `design.screen.elements`), with input in `schemas.ts`.
- **New port:** `CanvasInspectPort` (`computed({ screenId, handle }) → { box, styles }`) in `ports.ts`, added as `inspect?` on `DesignCanvasDependencies`. When it is bound, the command adds computed box and styles.
- **Adapter:** a `createBrowserInspect` implementation in `adapters/browser-capture/` reusing its offline frame (`frame.ts`).
- **UI:** a small React `InspectPanel` under a new `/inspect` entry (`src/inspect/`) showing box model, CSS, tokens and colour formats. Colour formats go through an injected formatter, so `culori` stays optional.
- **Size:** ~600–900 LOC with tests.

**2. Auto layout semantics and constraints (Gap 2).**
- Add `src/commands/layout.ts` with `design.screen.setLayout` and `design.screen.setConstraints`.
- They translate Figma vocabulary into allowlisted CSS:
  - stack/grid, direction, gap, padding, alignment, wrap on the container
  - hug (`fit-content`, `flex: none`), fill (`flex: 1 1 0`, `align-self: stretch`) and fixed on children
  - absolute children and constraints (`position: absolute`, `left/right/top/bottom`, percentages, `translate` for centre)
- Extend the allowlist in `commands/screen.ts` (`position`, `inset*`, `flex`, `flex-grow/shrink/basis`, `align-self`, `grid-template-columns/rows` restricted to `repeat(n, …)`/`fr`/px) without loosening the value regexes. Apply edits through `patchInlineStyle`.
- Register both in `registrations.ts`, `schemas.ts` and `command-dispatch.ts`.
- Add a read-back `design.screen.layout` that reports the derived mode per handle.
- No new vendor port. Optionally declare `CanvasLayoutPort` (headless geometry) in `ports.ts` with a `browser-capture` implementation, and defer Taffy.
- **Size:** ~400–700 LOC.

**3. Screen create, duplicate and variations (prerequisite for F2 and F8).**
- Add `design.screen.create` (HTML, CSS, title, viewport width, position) and `design.screen.duplicate` (deep copy with new screen ID; handles kept; hotspots optionally re-targeted) in `commands/screen.ts` or a new `commands/screen-create.ts`.
- Add `design.screen.remove`, which requires confirmation the same way `design.checkpoint.restore` does in `registrations.ts`.
- Validate HTML through the existing `CanvasHtmlPort` (duplicate-handle check in `elementsFor`), and place the screen with `arrangeBoard`'s geometry rules from `commands/board.ts`.
- Add `design.screen.explore`, a thin helper that duplicates a screen N times (N ≤ 6) side by side and returns the new IDs for the agent to edit. That gives Paper/Stitch-style "N directions", recorded in one checkpoint per turn.
- No new port.
- **Size:** ~400–600 LOC.

**4. SVG export (Gap 4a).**
- Widen `CanvasMime` in `contracts.ts` with `'image/svg+xml'` and `CanvasRenderPort.render`'s `format` in `ports.ts` with `'svg'`.
- Update `commands/export.ts` (`formatResult`) and register `design.export.svg` in `registrations.ts` and `command-dispatch.ts`, gated like png/pdf.
- In `adapters/browser-capture/`, add an SVG path: a foreignObject serializer reusing `embedded-images.ts` and `geometry.ts`, with network resources still blocked.
- In `adapters/excalidraw/` and `sketch-editor/ports.ts`, add `exportToSvg` to `SketchEditorEnginePort` so drawings export as true SVG.
- No new port, only the widened `CanvasRenderPort`. A later optional `/adapters/satori` (MPL-2.0) can implement headless vector export.
- **Size:** ~300–450 LOC.

**5. Prototype player with transitions and smart animate (Gap 5).**
- Add a new `/prototype` entry (`src/prototype/`). `PrototypePlayer` (React) renders `board.startScreenId` through `BoardDocumentPort.resolveDocument`, routes clicks on `[data-agent-element]` hotspots through `stepFlow` (`commands/flow.ts`), and supports back and overlays.
- Extend `CanvasHotspot` in `contracts.ts` with an optional `transition: CanvasTransition` (kind, direction, duration, easing) and `trigger: 'click'|'hover'|'after-delay'`. Validate it in `commands/flow.ts`, `schemas.ts` and the `design.flow.link` description.
- **New port:** `CanvasTransitionPort` in `src/prototype/ports.ts`. The default `viewTransitionPlayer` uses `document.startViewTransition` and sets `view-transition-name` from matching handles on both screens, which gives smart animate. Dissolve, slide and push are CSS on the view-transition pseudo-elements, and an instant fallback is used when the API is missing.
- Leave `/adapters/motion` for a later job.
- **Size:** ~700–1,000 LOC.

**6. Component properties, step A (Gap 3).**
- Extend `CanvasComponent` in `contracts.ts` with optional `html` and `properties` (text, boolean), and `CanvasInstance` with optional `props`.
- Rewrite `materialize` in `commands/component.ts`:
  - when `html` is present, it replaces the instance element's inner HTML (by source range) with the definition, then fills `data-prop` text slots (escaped with `escapeText`) and toggles boolean slots via `hidden`
  - legacy text-only components behave exactly as today
- Add `design.component.setProps` and extend `create/update` schemas in `schemas.ts` and `registrations.ts`.
- Tests must prove instance overrides survive definition updates and that an HTML definition cannot inject handles that collide with the host screen.
- No new port.
- **Size:** ~500–700 LOC.

**7. Component variants, step B (Gap 3).**
- Add `variants` (a property-value key mapped to HTML) and `swap`-type properties to `CanvasComponent`.
- Instances select a variant through their props. Add `design.component.addVariant`, `design.component.removeVariant` and `design.component.setVariant`.
- Extend `design.component.list` to report the variant matrix.
- Files: `contracts.ts`, `commands/component.ts`, `schemas.ts`, `registrations.ts`, `command-dispatch.ts`, and the `design.checkpoint.diff` kind list in `contracts.ts` (`CanvasChange.kind` gains `'variant'`).
- No new port.
- **Size:** ~400–600 LOC. Depends on job 6.

**8. Layout grids, rulers and smart guides (Gap 6).**
- Add optional `grids` and `guides` to `CanvasScreen` in `contracts.ts`, with `design.screen.setGrid` and `design.screen.setGuides` commands.
- **New port:** `CanvasSnapPort` (`snap`, `measure`) in a new `src/guides/ports.ts`, with a vendor-free overlay `src/guides/GuidesOverlay.tsx` (rulers, column grid via CSS gradients, measurement lines with labels) used from `board/ScreenFrame.tsx`.
- Adapter `/adapters/grida-snap` wraps `@grida/cmath` (MIT) `snap` and `measure`.
- Enable Excalidraw object snapping and grid by default in `adapters/excalidraw/board.tsx` (`initialAppState`), so board-level smart guides with gap distances work immediately.
- **Size:** ~700–900 LOC.

**9. Boolean ops and vector items (Gap 1a).**
- Add `'vector'` to `CanvasBoardItem['kind']` with `path: { d, fillRule }`, `fill` and `stroke` in `contracts.ts`.
- **New port:** `CanvasPathOpsPort` (`combine`, optional `outlineStroke`) in a new `src/vector/ports.ts`, added as `pathOps?` on `DesignCanvasDependencies`.
- Add `design.vector.create` and `design.vector.boolean` in a new `commands/vector.ts`. The boolean command replaces the operands with the result item and records it in the turn checkpoint.
- Adapter `/adapters/paper` (paper.js 1.0, MIT) runs headless. Its first test is the spike proving Node boolean ops without jsdom.
- Render vector items on the board through `BoardDocumentPort.renderImage` or an SVG data-URL image element in `adapters/excalidraw/board-scene.ts`.
- **Size:** ~400–600 LOC. The pen-tool editor (Gap 1b, ~1,000–1,500 LOC, a new `src/vector-editor/` entry using `svgpath`) is a follow-up job.

**10. Design lint and self-check (F9).**
- Add `design.screen.lint` in a new `commands/lint.ts`.
- **Headless checks** over screen HTML through `CanvasHtmlPort`:
  - hard-coded colours or lengths that equal a board token (token drift)
  - missing `alt` on images
  - interactive elements without accessible text
  - duplicate or unstable handles
  - hotspots pointing at removed screens
- **Port-backed checks:** WCAG contrast through an injected `CanvasLintPort` (`contrast(screenId, handle)` computed in the browser via `browser-capture`). An optional `/adapters/axe` runs axe-core (MPL-2.0, unmodified) on the offline frame.
- Return a revision-pinned findings list that an agent can fix with `patchElement`.
- Files: `commands/lint.ts`, `registrations.ts`, `schemas.ts`, `command-dispatch.ts`, `ports.ts`, `adapters/browser-capture/`.
- **Size:** ~500–700 LOC.

### Next after the top 10, in order
1. Pen-tool editor (Gap 1b).
2. Responsive breakpoints per screen (F5): `breakpoints[]` plus breakpoint-scoped patches, and GrapesJS DeviceManager wiring in `html-editor/`.
3. SVG import with `CanvasSvgSanitizerPort` and a DOMPurify adapter (Gap 4b).
4. Board file export/import for git (F10).
5. `.fig` import through the OpenPencil packages, 2–3 jobs (Gap 4c).
6. Real-component placeholders bridging the A2UI catalog (F3).
7. Prototype state variables (F7).
8. Visual revision diff with pixelmatch (F11).

---

## 12. Owner decisions surfaced (none block the top 10)

- **BSL-1.0 (Boost)** is permissive and OSI-approved but not on the stated list. It only matters if Clipper2 is adopted for stroke offsetting.
- **.fig import** relies on a reverse-engineered proprietary format. Shipping it is a product and legal call.
- **paper.js 1.0** is a release candidate after a long dormancy. Pin it, and keep the port narrow so Clipper2 or CanvasKit could replace it.

## Owner decisions (2026-12-15)
- Paper.js 1.0 release candidate: approved as a dependency (job 9 may proceed).
- Scheduling: parked for now; the owner may run the ranked top 10 as an overnight Savant batch. Steward reminder set for 21:30 on 12-15.
- Still open: Figma (.fig) import, and Clipper2's Boost licence.
