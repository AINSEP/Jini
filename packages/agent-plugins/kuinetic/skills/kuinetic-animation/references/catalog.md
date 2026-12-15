# kUInetic Reference


Attribute and effect lookup for kUInetic, the declarative `data-kui` animation library.
`SKILL.md` owns the motion rules. This is a catalog, not a tutorial.

**Authority:** kUInetic source, package `kuinetic` v0.5.0 (MIT, kuinetic.com), checked at
commit `9360cf91` on 2026-12-12. Source paths are relative to the kUInetic repo.

**Version lag.** Search the shipped bundle for recent spellings such as `stagger-ease:`,
`root-margin:`, `offsets:` on `tween`, or `enter-hover`. Use the shipped version's
`describe()` for declared effect parameters and `describeElement()` for inline reserved
keys. Foreign event sources and longhand attribute support are parser/runtime features.
An unknown effect is skipped, an unknown parameter is ignored, and rejected parameter
values can fall back to defaults. An unknown breakpoint token is ignored, while valid
bounds that form an empty band never match. See [Dev Warnings And Inspection](#dev-warnings-and-inspection).

Source: `package.json`, `src/index.ts`, `src/core/describe.ts`, `src/shared/parse.ts`,
`src/shared/params.ts`, `src/core/compile.ts`.

## Detect

- Authored `data-kui` or runtime-stamped `data-kui-fx` / `data-kui-state` in markup.
- A `vendor/kuinetic/` folder or a `kuinetic*.js` browser bundle.
- The `kuinetic` package or any of its documented subpath imports.
- `window.__kuinetic`, the browser bundle's shared animator.

Source: `package.json`, `src/browser/boot.ts`, `src/core/attrs.ts`.

## Install And Initialise

| Setup | Entry and start |
|---|---|
| Split browser files | `<link rel="stylesheet" href="kuinetic.css">` and `<script src="kuinetic.js"></script>`. Minified variants are `kuinetic.min.css` and `kuinetic.min.js`. The separate stylesheet loads independently. |
| One browser tag | `kuinetic.all.js` or `kuinetic.all.min.js` embeds the same core CSS and boot. |
| Browser start | Core creates `window.__kuinetic` with `observe: true` and starts at `DOMContentLoaded`, or immediately if parsing has finished. A factory call before the first scan can supply custom options. After the scan a call with different options can create a second animator. |
| Manual browser start | Put `data-kui-manual` on the core script, then call `kuinetic.kuinetic({ observe: true }).start()`. Loaded tiers still register into manual animators. The same attribute on a tier opts that tier out of auto-registration. |
| npm / ESM | Install `kuinetic`. Use `import { kuinetic } from 'kuinetic'` and `import 'kuinetic/css'`, then `kuinetic({ observe: true }).start()`. The root module also has a default factory export. Importing it never starts a scan. |
| Selective ESM | `kuinetic/core` exports `Animator`, `createAnimator` and the core APIs. `kuinetic/effects` exports `createRegistry` and registrars for selected families. Pass the chosen registry to the animator. |
| React | `import { Kui } from 'kuinetic/react'` and import `kuinetic/css`. `<Kui fx={...}>` renders a div with `data-kui`. `fx` accepts a string, a typed step object, or an array of steps and wins over the raw `data-kui` prop. The component installs its declaration on mount and releases it on cleanup. React 18 or 19 is an optional peer. |
| Other package exports | `kuinetic/advanced`, `kuinetic/notes` and `kuinetic/package.json`. See [Opt-In Tiers](#opt-in-tiers) for registration and notes. |

Source: `package.json`, `scripts/build-tiers.mjs`, `scripts/build-standalone.mjs`,
`src/browser/boot.ts`, `src/index.ts`, `src/core/index.ts`, `src/effects/index.ts`,
`src/react/kui.tsx`, `src/shared/fx.ts`.

## Attribute Grammar

```html
<h2 data-kui="fade-up 700ms 120ms ease-out distance:16px, blur-in 400ms at:-200ms">
```

- Each comma step starts with an effect name, then positional **duration → delay → easing**
  or `duration:` / `delay:` / `ease:` where declared. A positional value wins over
  the corresponding named parameter. Quote selectors or other values with top-level
  spaces or commas, as in `target:'.stops > li'`.
- Compose disjoint property channels. For conflicting tracks, the earlier one normally
  wins with a warning. Some same-channel tracks can coexist when their gates are disjoint
  or they form a supported sequential handoff.
- Reuse a composition with `<template data-kui-define="card-in" data-kui="fade-up 700ms, blur-in 400ms at:-200ms">`
  and reference it as `data-kui="card-in 300ms"`. Definitions are inert.
- Longhands `data-kui-on` and `data-kui-threshold` remain. Inline `on:` and `threshold:`
  take precedence. Use `timeline:` and `range:` in place of `data-kui-timeline`, and
  group keys such as `data-kui="cascade:90ms order:center"` in place of `data-kui-stagger`.
- `<html data-kui-cloak>` hides entrances on the generated cloak list until start, with
  a CSS release if JS never boots. `data-kui-reveal` is a per-element cloak override
  for author CSS and relies on JS to release the extra hide.
- Runtime stamps include `data-kui-fx`, `data-kui-state`, `data-kui-unmatched`,
  `data-kui-part` and `data-kui-rm`. Treat them as output.
- Effect-specific markup includes `data-kui-flight-source` for `image-flight`,
  `data-kui-cursor-content` / `data-kui-cursor-label` for cursor target content,
  `data-kui-expand-content` for `group-expand`, `data-kui-lightbox-skip` for gallery
  exclusions, and `data-kui-sphere-artwork` for sphere depth blur.

Source: `src/shared/parse.ts`, `src/core/compile.ts`, `src/core/attrs.ts`,
`src/core/element-config.ts`, `src/core/bundles.ts`, `src/core/stagger.ts`,
`src/core/animator.ts`, `src/css/base.css`, `src/css/presets.generated.css`,
`src/effects/catalog/image-flight.ts`, `src/effects/catalog/interaction.ts`,
`src/css/interaction.css`, `src/showcase/lightbox.ts`, `src/css/carousel.css`.

## Reserved Keys

Element keys written on a retargeted step ordinarily scope to that target group and
inherit unset values from the host. `rm:`, `func:` and `every:` apply across the attribute.

| Key | Values |
|---|---|
| `on:` | `enter` (one-shot reveal default), `leave`, `enter-hover` (enter once, replay finished entrances on hover/focus), `load`, `manual`, `hover` / `unhover`, `focus` / `blur`, `click`, DOM or custom events, or a start/end pair such as `enter/leave` or `hover/unhover`. |
| `via:` | Inline source selector, e.g. `on:click via:#play` or `on:enter via:#sentinel`. Longhand spelling `data-kui-on="click from:#play"`. Inline `on:` replaces the longhand including its source. Inline `via:` can supply a source for a longhand activation. |
| `actions:` | Actions in crossing order enter, leave, enter-back, leave-back. Slash-separated `play` `pause` `resume` `reverse` `reset` `restart` `complete` `none`. |
| `threshold:` / `root-margin:` | Visible fraction, e.g. `30%` or `0.3` (default `0%`). Observer root margin takes one to four px or % values, e.g. `root-margin:'0px 0px -15% 0px'`. |
| `timeline:` / `range:` | `time` (default), `view`, `scroll`, `pointer`, `pin`, subject to renderer support. View/scroll syntax includes axis `block` / `inline` / `x` / `y` and optional named timeline. `timeline:'scroll root'` uses the document scroller. Default ranges are `entry 0% cover 60%` for view and `0% 100%` for scroll. |
| `latch:` | `true` / `false`. Hold a supported scroll-linked track at completion. For `timeline:pin`, set the latch on the progress source. |
| `at:` | Relative to the previous step. `after` anchors to its end, `with` to its start. Also `-200ms`, `+100ms`, `with+150ms`. |
| `repeat:` / `repeat-delay:` / `yoyo:` | Total plays or `infinite`. `repeat-delay:300ms` adds a hold between eligible repetitions. `yoyo:true` alternates CSS keyframe direction. Repeatable JS effects replay whole runs. Infinite repeat is refused on `view`, `scroll` and `pin`. |
| `above:` / `below:` / `wide:` / `narrow:` | Viewport min inclusive / max exclusive with `above:` / `below:`. Use `wide:` / `narrow:` for CSS keyframe effects against the nearest `data-kui-container` ancestor. Scale `sm` 40rem, `md` 48rem, `lg` 64rem, `xl` 80rem, `2xl` 96rem. JS-rendered entries drop container gates with a warning. |
| `cascade:` / `spread:` / `stagger-ease:` | Time step or total start budget on the parent. `spread:` wins if both are present. `stagger-ease:` shapes offsets within that budget with `linear`, `ease`, `ease-in`, `ease-out` or `ease-in-out`. Effect-specific `stagger:` remains separate. |
| `order:` / `cols:` / `along:` | `start` `end` `center` `edges` `random`, a child index or a normalized `x/y` grid point. `cols:6` or `cols:auto` and `along:x` / `along:y` for grid rank. |
| `target:` / `scope:` | On effects without a declared `target` parameter, retarget to matching descendants (`scope:self` default, `scope:page` for page matches). `target:@children` means `:scope > *`. A primitive that declares `target` handles the selector itself. Some effects require their own subtree and stay on the host. |
| `split:` / `rows:` | Retarget compatible effects to generated `chars`, `words` or `tiles`. Tiles need an image and positive integer `cols:` and `rows:`, at most 256 tiles. `fit:stretch` can stretch the tile image. |
| `rm:` | `shorten`, `crossfade` or `disable` in increasing strictness. The strictest applicable policy wins. |
| `func:` | Name of a trusted global callback for `kui:finish`. |
| `every:` | One replay/advance per interval while in view, the tab is visible, and playback is eligible. Positive times below 2s are clamped. |

DOM event sources bind to the matches found during installation. Viewport triggers
observe the first match. `valid` tracks native control validity on input/change and
clears on form reset. Named `hover` supports touch taps. `kui:swipe` is emitted by
swipe effects.

Source: `src/shared/parse.ts`, `src/shared/activation.ts`, `src/core/activation.ts`,
`src/core/element-config.ts`, `src/core/event-sources.ts`, `src/shared/toggle-actions.ts`,
`src/shared/breakpoints.ts`, `src/shared/repeat.ts`, `src/shared/sequence.ts`,
`src/shared/stagger-config.ts`, `src/shared/scroll/ranges.ts`, `src/core/compile.ts`,
`src/core/target.ts`, `src/core/cadence.ts`, `src/core/hover-activation.ts`,
`src/effects/catalog/media-shared.ts`, `src/effects/swipe-event.ts`.

**Easing.** `linear` `ease` `ease-in` `ease-out` `ease-in-out` `step-start` `step-end`
`expo-in` `expo-out` `expo-in-out` `back-in` `back-out` `back-in-out` `quart-out`
`circ-out` `spring` `bounce`. Functions `cubic-bezier()` `steps()` `linear()`
`spring(bounce:0.3)` and `spring(stiffness:400 damping:20 mass:1)`. Spring bounce
ranges from 0 to 0.85 and shapes the curve within the authored duration. For a
custom ease such as `ease:swift-out`, define `--kui-ease-swift-out`.

Source: `src/shared/parse.ts`, `src/shared/easing.ts`, `src/shared/params.ts`,
`src/core/easing.ts`.

## Dev Warnings And Inspection

- The animator defaults to `consoleReporter()`. Pass `silentReporter()` to opt out or
  `collectingReporter()` to accumulate diagnostics. Browser boot warnings use the console directly.
- `describe(name, options?)` returns the primitive, renderer, declared parameters, effective
  defaults, accepted forms and which positional slots the effect honors. Unregistered names
  return `undefined`.
- `describeSteps(value, options?)` shows parsed steps and their written arguments.
  `describeElement(value, options?)` also lists inline reserved keys and element writes.
  These inspect the declaration, with derived target and bundle resolution owned by the runtime.
- Pass `{ registry: kui.registry }` to include registered tier and custom effects.
  Pass `{ notes: PARAM_NOTES }` for optional prose and required hints. Parameter metadata
  comes from the registry and covers declared keys. See the tween entry for dynamic keys.

Source: `src/index.ts`, `src/core/describe.ts`, `src/core/reporter.ts`,
`src/core/animator.ts`, `src/browser/boot.ts`, `src/notes/index.ts`.

## Events And API

- `kui:start`, `kui:finish`, `kui:reverse-finish`, `kui:cancel` bubble with
  `detail { effects, activation, timeline, reason }` plus `host` on derived matches.
- `kui` is the animator. `kui.play(target, effect, options)`, `kui.activate(el)`,
  `kui.deactivate(el)`, `kui.control(target)` (`pause`, `play`, `reverse`,
  `seek(0..1)`, `timeScale`, `progress`, `state`), `kui.process(el)`, `kui.reset(el)`.
  Playhead control applies to time-based CSS animations.
- `kui.processDeclaration(el, parsed)` installs a pre-parsed declaration.
  `kui.forget(el)` releases its ownership and `kui.destroy()` tears down the animator.
- `data-kui-time-scale` supplies a scale from the closest marked ancestor for
  supported timing. `slow-mo` writes it.

Source: `src/core/control.ts`, `src/core/play.ts`, `src/core/animator.ts`,
`src/core/time-scale.ts`, `src/shared/fx.ts`, `src/shared/showcase/controls.ts`.

## Effects By Family

Each row shares a declared parameter schema. **T** stands for `duration`, `delay`,
`ease` and `stagger`. A dash means the schema declares no parameters. For preset-specific
defaults, accepted values, and positional timing support, use `describe(effect)`.

Source: `src/effects/index.ts`, `src/effects/fx-types-source.ts`, `src/shared/fx-params.generated.ts`.

### Entrance and exit

Base timing is `600ms ease-out`. Directional fades default to `distance:24px` and
slides use `100px`. `back-in-up` and `back-in-down` use `120px` and `expo-out`.
`pop-in` uses `scale:0.6 ease:back-out`, and `bounce-in` uses `scale:0.3 ease:bounce`.

| Effects | Parameters |
|---|---|
| `fade-in` `fade-up` `fade-down` `fade-left` `fade-right` `slide-up` `slide-down` `slide-left` `slide-right` `slide-inline-start` `slide-inline-end` `slide-block-start` `slide-block-end` `back-in-up` `back-in-down` `reveal-once` `fade-out` `fade-out-up` `fade-out-down` `fade-out-left` `fade-out-right` `slide-out-up` `slide-out-down` `slide-out-left` `slide-out-right` `fade-up-right` `reveal-direction-aware` `bounce-in-down` `bounce-in-up` | **T** `distance` `opacity` |
| `zoom-in` `pop-in` `bounce-in` `zoom-out` `pop-out` | **T** `scale` |
| `zoom-in-up` `zoom-in-down` | **T** `distance` `scale` |
| `flip-in-x` `flip-in-y` `flip-out-x` `flip-out-y` | **T** `angle` `perspective` |
| `rotate-in` `swing-in` `rotate-in-left` `rotate-in-right` `rotate-out` | **T** `angle` `origin` |
| `roll-in` `roll-out` | **T** `angle` `distance` |
| `blur-in` `blur-out` | **T** `blur` |
| `fade-blur-up` `fade-blur-in` | **T** `blur` `distance` `opacity` |
| `fade-zoom-rise` | **T** `distance` `opacity` `scale` |

Source: `src/effects/catalog/core.ts`, `src/effects/catalog/direction-reveal.ts`, `src/shared/motion/entrances.ts`, `src/shared/motion/rotation.ts`, `src/shared/motion/scale.ts`.

### Scroll and pin

`pin-section` defaults to `distance:100vh spacer:true`. `offset-top:` defaults to
`--kui-pin-offset`, then 0px. `sticky-above:` / `sticky-below:` gate the sticky hold.
`scrollytelling-step` with `target:` publishes `data-kui-step-state` (before/active/after)
and `--kui-step`. `timeline:pin` uses the pin's scroll progress. Set `--kui-pin-duration`
on the pinned section to share a timing scale across tracks. `.kui-pin-fill` and
`.kui-pin-bleed` use the available viewport height.

| Effects | Parameters |
|---|---|
| `parallax-y` `parallax-x` `depth-layer` | **T** `distance` |
| `parallax-scale` `parallax-rotate` `scroll-desaturate` `scroll-skew` | **T** `from` `to` |
| `scroll-fade` | **T** `opacity` |
| `scroll-progress-bar` `scroll-progress-bar-y` | **T** |
| `scroll-progress-ring` | **T** `length` |
| `pin-section` `pin-until` `pin-spacer` `stacking-cards` | `distance` `offset-top` `spacer` `sticky-above` `sticky-below` |
| `horizontal-scroll` | `distance` `offset-top` `scope` `target` `travel` |
| `scrollytelling-step` `scroll-progress` | `distance` `page` `scope` `smooth` `steps` `target` |
| `sequence-scrub` `video-scrub` | `distance` `frames` `offset-top` `scope` `spacer` `src` `target` |
| `scroll-snap-x` `scroll-snap-y` | `align` `autoplay` `axis` `hover` `pause` `scope` `strictness` `target` |
| `scroll-spy` | `distance` `offset-top` `scope` `sections` `target` |
| `smooth-scroll-to` | `behavior` |

Source: `src/effects/catalog/core.ts`, `src/effects/scroll-mechanics/presets.ts`, `src/shared/scroll/mechanics.ts`, `src/effects/scroll-mechanics/primitives.ts`, `src/css/scroll.css`, `src/core/declarations.ts`.

### Text

Split reveal gaps are 30ms for chars, 90ms for words, and 160ms for lines. `direction:`
takes `fade`, `up`, `down`, `mask` or `rise-mask`. `rise-mask` moves units from 120%
below their resting position within a clip. `--kui-mask-bleed` adds room at the clip
edge and defaults to 0px.
Use leaf hosts for splitting and typing so interactive descendants stay intact.

| Effects | Parameters |
|---|---|
| `split-chars` `split-words` `split-lines` `text-reveal-up` `text-reveal-down` `text-reveal-mask` | **T** `direction` `hold` `unit` |
| `typewriter` `typewriter-loop` | `delay` `erase` `interval` `loop` `rhythm` `step` `words` |
| `scramble` `decode` `glitch` | `charset` `delay` `revealEvery` `step` |
| `word-cycler` | `delay` `from` `interval` `step` `swap` `words` |
| `highlight-sweep` `underline-draw` | **T** `color` `position` |
| `gradient-shimmer` `text-outline-fill` `redaction-reveal` | **T** |
| `gradient-sweep` | **T** `color` `fill` |
| `text-wave` `text-jitter` | `delay` `motion` `stagger` |
| `marquee` `marquee-scroll-linked` | **T** `speed` |
| `text-3d-extrude` | **T** `angle` `distance` |
| `var-weight` `var-width` `var-slant` | **T** `from` `to` |
| `var-axis` | **T** `axis` `from` `to` |
| `text-path` | `curve` `delay` `distance` `duration` `ease` `from` `loop` `to` |

Source: `src/effects/catalog/text.ts`, `src/shared/text/reveal.ts`, `src/effects/svg/text-path.ts`, `src/css/text.css`.

### Media and paths

`image-flight` looks for its image inside the closest `data-kui-flight-source` wrapper
or on the host. `motion-path` accepts quoted percentage waypoints in `distance:`
and a `guide:true` path guide. `from:` and `to:` set the scalar endpoints.

| Effects | Parameters |
|---|---|
| `wipe-up` `wipe-down` `wipe-left` `wipe-right` `wipe-circle` `wipe-diagonal` `curtain-reveal` `before-after-wipe` | **T** `start-inset` `start-size` |
| `mask-reveal` | **T** `direction` `edges` |
| `ken-burns` `ken-burns-out` | **T** `distance` `scale` |
| `blur-up` | **T** `blur` `distance` |
| `image-parallax-frame` | **T** `distance` |
| `slat-assemble` | **T** `angle` `axis` `fold` `from` `slats` |
| `duotone-hover` `grayscale-hover` `saturate-hover` | **T** |
| `bg` `background` `video-backdrop` `video-hero` | `autoplay` `fit` `focus` `loop` `overlay` `overlay-opacity` `poster` `rate` `src` |
| `motion-path` `path-arc` `path-loop` `path-swoop` `path-wave` | **T** `anchor` `distance` `from` `guide` `path` `rotate` `to` `viewbox` |
| `glass` | `blur` `opacity` `radius` `rim` `rim-width` `saturate` `sheen` `tint` |
| `rotate-static` | `angle` |
| `video` | — |
| `lightbox-open` | **T** `scale` |
| `image-flight` | `delay` `destination` `duration` `ease` `image` `lift` |
| `line-boil` | `amount` `fps` |

Source: `src/effects/catalog/media.ts`, `src/effects/catalog/image-flight.ts`, `src/effects/catalog/line-boil.ts`, `src/effects/motion-path/index.ts`, `src/effects/catalog/materials.ts`, `src/effects/catalog/transforms.ts`.

### Hover, pointer and gestures

`lift` defaults to `220ms distance:6px`, `pop` to `scale:1.06`, and `press-depth`
to `120ms scale:0.96`. Core button/link hover presets have focus-visible twins.
`group-expand` can reveal a descendant marked `data-kui-expand-content`.

| Effects | Parameters |
|---|---|
| `lift` `lift-shadow` | `delay` `distance` `duration` `ease` |
| `pop` | `delay` `duration` `ease` `press` `scale` |
| `shine-sweep` | `angle` `color` `delay` `duration` `ease` `width` |
| `split-flap` `icon-wiggle` `icon-bounce` | `delay` `duration` `ease` |
| `border-draw` | `color` `delay` `duration` `ease` `outset` `width` |
| `border-glow` `underline-slide` `underline-center` | `color` `delay` `duration` `ease` |
| `beam-border` | `arc` `color` `delay` `duration` `outset` `softness` |
| `icon-spin` | `delay` `duration` |
| `tilt-3d` | `maxAngle` `perspective` |
| `tilt-parallax` | `strength` |
| `cursor-follow` `cursor-lag` `cursor-label` `cursor-invert` | `damping` `dot-class` `label` `mass` `match` `over` `snap` `stiffness` |
| `cursor-spotlight` | `gradient` |
| `press-depth` | `color` `delay` `depth` `duration` `ease` `scale` |
| `group-dim` | `delay` `duration` `ease` `opacity` |
| `masked-label-swap` `masked-label-swap-x` `masked-label-swap-diagonal` | **T** `distance` |
| `hover-intent` | `bg-color` `color` `delay` `distance` `duration` `ease` `place` `radius` `target` `tease` |
| `anchored-preview` `anchored-preview-bottom` `anchored-preview-left` `anchored-preview-right` | `bg-color` `color` `delay` `distance` `duration` `ease` `gap` `place` `radius` `scale` `target` `tease` |
| `search-expand` | `collapsed` `delay` `duration` `ease` `width` |
| `proximity-glow` | `color` `duration` `ease` `outset` `radius` `width` |
| `proximity-field` | — |
| `drag` `drag-x` `drag-y` `drag-inertia` `throwable` `elastic-pull` `rubber-band` `snap-back` | `axis` `bounds` `damping` `detents` `handle` `inertia` `limits` `lock` `mass` `momentum` `publish` `resistance` `return` `stiffness` `wrap` |
| `swipe` `swipe-x` `swipe-y` | `axis` `velocity` |
| `long-press` | `duration` `held` |
| `magnetic` `magnetic-snap` | `damping` `mass` `radius` `stiffness` `strength` |
| `cursor-trail` | `images` `spacing` |
| `group-expand` | `delay` `duration` `ease` `grow` |

Source: `src/effects/catalog/interaction.ts`, `src/effects/catalog/interaction-states.ts`, `src/effects/catalog/interaction-reveal.ts`, `src/effects/catalog/interaction-proximity.ts`, `src/effects/gestures/index.ts`, `src/shared/pointer/descriptors.ts`, `src/css/interaction.css`.

### Feedback, numbers and forms

`skeleton-to-content placeholder:'.skeleton'` hides matching siblings when activated.
`ripple origin:pointer` uses a pointer origin when one is available. `count-up`
defaults to 1600ms. Author the counter's final text. `submit-to-spinner-to-check`
can start from `start:submit` and advances on timers (`load:1200ms hold:1500ms`).
`copy-confirm` fades in and out over 1400ms and ends hidden, including after shortened playback.

| Effects | Parameters |
|---|---|
| `skeleton-shimmer` `spinner` `spinner-ring` `progress-indeterminate` `shake-error` `copy-confirm` `progress-ring` `progress-segments` `gauge-sweep` `star-rating-fill` `sparkline-draw` `donut-sweep` `focus-ring-grow` `validate-shake` `validate-check` | **T** |
| `skeleton-to-content` | **T** `placeholder` |
| `spinner-dots` | **T** `dotSize` |
| `toast-slide-in` `toast-slide-out` `pull-to-refresh` | **T** `distance` |
| `wobble` | **T** `direction` `y` |
| `ripple` | **T** `color` `extent` `origin` `startScale` `strength` |
| `badge-pop` `count-bump` `heart-burst` | **T** `scale` |
| `confetti-burst` | **T** `color1` `color2` `color3` `color4` `color5` `distance` `fan` `origin` `pieces` `scale` `size` `spill` |
| `count-up` `count-down` `count-currency` `count-percent` `count-compact` | `currency` `decimals` `delay` `duration` `ease` `format` `from` `to` |
| `odometer-roll` | `attribute` `delay` `duration` `from` `to` |
| `progress-bar` | **T** `from` |
| `label-float` `input-underline-grow` `checkbox-draw` | — |
| `strength-meter` `range-fill` | `delay` `duration` `ease` |
| `toggle-morph` `radio-fill` | `scale` |
| `submit-to-spinner-to-check` | `delay` `duration` `ease` `hold` `load` `start` |
| `step-progress` `carousel` | `autoplay` `controls` `delay` `duration` `ease` `hover` `jump` `lightbox` `main` `next` `pause` `peek` `prev` `rest` `scope` `steps` `target` |
| `number-formatting` | `attribute` `delay` `duration` `ease` |

Source: `src/effects/catalog/feedback.ts`, `src/effects/catalog/numbers.ts`, `src/effects/catalog/number-tokens.ts`, `src/effects/forms/index.ts`, `src/shared/motion/bursts.ts`, `src/shared/forms/descriptors.ts`.

### SVG and icons

Path draws can take `length:`. `hamburger-to-x` and `plus-to-minus` track
`aria-expanded`, while `play-to-pause` follows `aria-pressed`. `values:` generates
marks for `chart-bar-grow`, `chart-line-draw` and `chart-area-fill`.

| Effects | Parameters |
|---|---|
| `draw-stroke` `draw-signature` `draw-underline` `checkmark-draw` `cross-draw` `chart-line-draw` `gradient-stroke` | **T** `length` |
| `hamburger-to-x` `play-to-pause` `plus-to-minus` | `delay` `duration` `ease` `parts` `toggle` |
| `icon-morph` `blob-morph` | `colors` `delay` `duration` `ease` `from` `label` `loop` `to` |
| `chart-bar-grow` | **T** `from` |
| `chart-area-fill` `heart-fill` `bookmark-fill` | **T** `outline` `toggle` |
| `logo-build` | **T** |

Source: `src/effects/svg/index.ts`, `src/effects/svg/morph-loop.ts`, `src/shared/svg/draw.ts`, `src/shared/svg/morph.ts`, `src/shared/svg/icons.ts`, `src/effects/svg/icon-parts.ts`.

### Layout, open states, transitions and navigation

The open presets use `@starting-style`. Open native dialogs and popovers through
their APIs, and toggle `data-open` on ordinary elements. Those presets cover
repeated opening from `display:none`. `view-swap` supports `type:kui-tv-static`.
`pause-scope` can generate a control and stamps `data-kui-paused`.

| Effects | Parameters |
|---|---|
| `flip-reorder` `flip-filter` `flip-sort` `flip-shuffle` `expand-to-modal` `grid-to-list` `masonry-reflow` | `attribute` `by` `controls` `delay` `duration` `ease` `leave` `nested` `scale` |
| `accordion-height` | `attribute` `axis` `delay` `duration` `ease` |
| `tab-indicator-slide` | `attribute` `delay` `duration` `ease` `follow` |
| `fade-open` | `backdrop` `backdrop-blur` `delay` `duration` `ease` `enter-delay` `origin` `radius` `shape` |
| `pop-open` `scale-open` | `backdrop` `backdrop-blur` `delay` `duration` `ease` `scale` |
| `drop-open` | `angle` `backdrop` `backdrop-blur` `delay` `distance` `duration` `ease` `radius` `step` |
| `slide-open-up` `slide-open-down` | `backdrop` `backdrop-blur` `delay` `distance` `duration` `ease` |
| `page-morph` | `name` |
| `view-swap` | `attribute` `controls` `delay` `type` `value` `values` |
| `page-fade` `page-slide` | **T** `distance` |
| `curtain-wipe` `menu-stagger-open` `menu-fullscreen` `dropdown-open` `drawer-slide` `mega-menu-drop` | **T** |
| `loading-bar` | **T** `from` |
| `header-shrink` `header-hide-on-scroll` `back-to-top-fade` | `offset` |
| `curtain` | `attribute` `color` `colors` `controls` `cover` `duration` `origin` `reveal` `scenes` `scope` `value` `values` |
| `switcher` | `attribute` `print` `reopen` `stage` |
| `pause-scope` | `pause` `paused` |

Source: `src/effects/layout/presets.ts`, `src/effects/catalog/discrete.ts`, `src/effects/catalog/view-transitions.ts`, `src/effects/catalog/curtains.ts`, `src/effects/catalog/switcher.ts`, `src/effects/catalog/pause-scope.ts`, `src/effects/navigation/index.ts`, `src/effects/three-d/index.ts`, `src/css/discrete.css`, `src/css/view-transitions.css`.

### Carousels, CSS 3D and widgets

`data-kui-lightbox-skip` excludes a gallery target. `data-kui-sphere-artwork`
marks an artwork child for sphere `depth-blur:`. Carousel step outputs include
`data-kui-step` and `data-kui-step-offset`. Deck controls may be marked at runtime.

| Effects | Parameters |
|---|---|
| `card-flip-x` `card-flip-y` `cube-rotate` `fold-panel` `book-page-turn` | **T** `angle` `parts` `perspective` `tumble` |
| `flip-card` | `delay` `duration` `ease` `perspective` `trigger` |
| `carousel-3d` `carousel-3d-high` `carousel-3d-low` `carousel-3d-inside` `carousel-orbit` | `arc` `autoplay` `axis` `controls` `copies` `delay` `depth-blur` `distance` `drag-axis` `duration` `ease` `facing` `gap` `grab` `hover` `jump` `lightbox` `next` `pause` `perspective` `plane` `prev` `radius` `rise` `scope` `shape` `speed` `spin` `start-offset` `target` `tilt` `timer` `travel` |
| `carousel-stack` | `autoplay` `blur` `controls` `copies` `delay` `depth` `distance` `duration` `ease` `fade` `grab` `hover` `jump` `leave` `leave-fade` `leave-rotate` `leave-x` `lightbox` `next` `pause` `pile` `prev` `rest-rotate` `rise` `scope` `shape` `shift` `shrink` `speed` `spin` `start-offset` `target` `timer` `travel` |
| `lightbox` `video-lightbox` | `arrow-gap` `arrows` `aspect` `caption` `duration` `ease` `flight` `loop` `media` `open` `scale` `scope` `target` |
| `compare` | `autoplay` `axis` `duration` `loop` `position` `positions` `reverse` |
| `carousel-fade` `carousel-slide` `video-hero-slideshow` `carousel-warp` | `autoplay` `controls` `duration` `ease` `enter-delay` `hover` `jump` `media` `mute` `next` `prev` `scope` `swipe` `target` `transition` |
| `scroll-story` | `offset-top` `sections` `side` `target` |
| `hotspots` | `marker` `scope` `target` |
| `device-frame` | `color` `kind` `radius` `screen-radius` |
| `slow-mo` | `controls` `rate` |
| `carousel-loop` | `attribute` `autoplay` `controls` `copies` `delay` `depth` `distance` `duration` `ease` `grab` `hover` `jump` `lightbox` `next` `pause` `perspective` `prev` `release` `rise` `scope` `shape` `speed` `spin` `start-offset` `target` `timer` `yaw` |
| `youtube` | `id` `title` |

Source: `src/effects/carousel/index.ts`, `src/shared/carousel/descriptors.ts`, `src/effects/three-d/index.ts`, `src/showcase/index.ts`, `src/shared/showcase/slides.ts`, `src/css/carousel.css`, `src/showcase/lightbox.ts`, `src/effects/step-index.ts`.

### Ambient loops

`beam-border-auto` is the always-on beam variant and loops indefinitely under the
standard motion preference.

| Effects | Parameters |
|---|---|
| `glow-pulse` | **T** `scale` |
| `aurora` `gradient-mesh` `gradient-border` `gradient-rotate-border` | **T** `from` `to` |
| `float` `bob` `floating-shapes` | **T** `distance` |
| `orbit` | **T** `angle` |
| `starfield` `dot-grid-drift` `line-grid-drift` `scanline` `spotlight-follow` `wave-blob` | **T** `from` |
| `beam-border-auto` | `arc` `color` `duration` `outset` `softness` |

Source: `src/effects/catalog/ambient.ts`, `src/effects/catalog/interaction.ts`.

### Generic tween

`tween` animates to authored values and `tween-from` starts from them. Quote lists
of 2–8 waypoints, e.g. `tween x:'0,40,100' offsets:'0%,30%,100%'`. Scalar numeric
properties can take relative `+=` / `-=` endpoints. CSS custom properties can be
named directly, e.g. `--progress:'0,1'`. Names beginning with `--kui-` are reserved.
Sizes and SVG geometry use separate CSS tracks. Positioning keys such as `top` and
`left`, skew and 3D rotation axes are outside the tween vocabulary.

| Effects | Parameters |
|---|---|
| `tween` `tween-from` | **T** `background-color` `background-ease` `blur` `border-radius` `border-radius-ease` `brightness` `color` `color-ease` `contrast` `cx` `cy` `filter-ease` `grayscale` `height` `hue-rotate` `invert` `offsets` `opacity` `opacity-ease` `origin` `perspective` `r` `rotate` `rotate-ease` `rx` `ry` `saturate` `scale` `scale-ease` `scale-x` `scale-y` `sepia` `svg-x` `svg-y` `toggle` `translate-ease` `width` `x` `y` `z` |

Source: `src/effects/tween/index.ts`, `src/shared/tween/descriptors.ts`, `src/shared/tween/properties.ts`, `src/shared/tween/waypoints.ts`, `src/effects/tween/custom-properties.ts`, `src/effects/tween/relative.ts`.

## Reduced Motion

- Each primitive declares or inherits a policy. The compiler folds to the strictest one
  across the whole declaration, including `target:` groups. `rm:` can tighten it.
  Accepted infinite repeats and running loops may promote the policy to `disable`.
- CSS responds live to `prefers-reduced-motion: reduce`. `shorten` gives animations
  1ms with zero animation delay. `crossfade` substitutes a 200ms CSS fade. `disable`
  removes the animation and clears opacity, transform-component, filter and motion-path
  from-states on the marked element. Marked transitions and covered parts shorten to
  1ms with zero delay under all three policies.
- The JS policy uses the capabilities snapshot. To apply a mid-session preference
  change, destroy and recreate the animator with `capabilities: detect(true)`. Runtime
  management of disabled playback can still prepare static fallbacks. For example, the
  count tween's reduced duration is 1ms and it resolves to the final value, while
  `step-progress` continues publishing its index. CSS still follows the media query when
  the JS option `reducedMotion: 'ignore'` is set.
- When activation is skipped by the runtime's `disable` gate, it emits `kui:finish`
  with `reason: 'reduced-motion'` and no `kui:start`.

Source: `src/core/compile.ts`, `src/core/host-facts.ts`, `src/core/animator.ts`,
`src/core/capabilities.ts`, `src/css/base.css`, `src/shared/numbers/playback.ts`,
`src/effects/catalog/numbers.ts`, `src/shared/forms/descriptors.ts`.

## Opt-In Tiers

### Advanced

Load `kuinetic.advanced.js` or `kuinetic.advanced.min.js` alongside a core browser
bundle. Plain and deferred tags work in either order. For ESM call
`registerAdvanced(animatorOrRegistry)` before scanning, or choose `registerShaders`,
`registerScenes`, `registerCamera`, `registerParticles`, `registerFluidCursor` or
`registerAudio` from `kuinetic/advanced`. The advanced tier ships no extra stylesheet.

| Effects | Parameters |
|---|---|
| `shaders` `shader-displace` `shader-fluid` `fluid-pointer` `shader-liquid` `liquid-distort` `shader-particles` `particle-field` `shader-morph` `image-morph` `shader-gradient` `gradient-liquid` `gradient-bands` `gradient-holo` `shader-logo` `logo-gradient` | `mode` `strength` `speed` `frequency` `chromatic` `iridescence` `tint` `color1`–`color5` `seed` `scale` `detail` `warp` `noise` `bands` `grain` `hue` `mask` `hover` `backdrop` `angle` `motion` `blend` `to` `progress` `scrub` `audio` |
| `scene` | `progress` `duration` |
| `scene-step` | `from` `to` `opacity` `x` `y` `scale` |
| `camera-scene` | `depth` `mouse-tilt` `audio` |
| `camera-layer` | `z` |
| `particle-dissolve` | `count` `radius` `color` |
| `fluid-trail` `cursor-fluid` `fluid-cursor` | `size` `viscosity` `color` |
| `audio-source` `audio-reactive` `audio-mic` | `source` `target` `smoothing` `fft` |

Advanced primitives declare `disable`. With reduced motion, generative shaders can
bake a still frame, `scene` holds its final frame, and `camera-scene` can retain a
stationary composition.

Source: `scripts/build-tiers.mjs`, `src/browser/boot.ts`, `src/advanced/index.ts`,
`src/shared/catalog/advanced.ts`, `src/shared/shader/options.ts`, `src/shared/scene/scenes.ts`,
`src/shared/scene/camera.ts`, `src/shared/simulation/particles.ts`,
`src/shared/simulation/fluid.ts`, `src/shared/simulation/audio.ts`,
`src/advanced/shaders.ts`, `src/advanced/scenes.ts`, `src/advanced/camera-3d.ts`.

### Notes And Source-Only 3D

- `kuinetic/notes` or browser `kuinetic.notes.js` supplies `PARAM_NOTES` for inspection.
- Source-only `model-3d` is registered by `registerModel3D` / `register3D` in
  `src/3d/`. Parameters are `src`, `spin`, `axis`, `tilt`, `light`, `target` and `poster`.
  v0.5.0 publishes neither a 3D export nor a 3D script bundle. The source prepares a
  canvas and fallback. A model renderer is absent.

Source: `package.json`, `scripts/build-tiers.mjs`, `src/notes/index.ts`, `src/3d/index.ts`,
`src/3d/model-3d.ts`, `src/shared/geometry/three-d/model-descriptor.ts`.
