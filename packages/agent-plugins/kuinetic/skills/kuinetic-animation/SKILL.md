---
name: "kuinetic-animation"
description: "Animate web UI with house defaults for timing, easing, staggering, scroll reveals, pinned sections, phones, reduced motion and micro-interactions. Detect and extend kUInetic (data-kui) first, then use CSS, WAAPI or an existing animation library. See references/catalog.md for the full data-kui catalog."
---

# kUInetic and UI Animation


Use this reference when implementing any animation: scroll reveals, text reveals,
transitions, pinned or scroll-linked sections, or micro-interactions.

Use this skill on its own for library choice, implementation defaults, and
micro-interaction recipes.

- [references/catalog.md](references/catalog.md): kUInetic syntax and every effect name used below.
- The `ui-ux-design` skill, when installed: `references/delight-and-motion.md` (where
  delight belongs, intensity, microcopy), `references/ui-loop.md` (the final restraint
  and motion review, category 6, and the accessibility baseline, category 8, including
  "understandable with reduced motion"), `references/components-and-states.md` (which
  states each component needs, feedback timing) and `references/foundations.md` (motion
  duration and easing as design tokens).

## Library Choice: kUInetic First

1. **Detect kUInetic before writing any motion.** Use the signals in
   [catalog](references/catalog.md#detect). Look for `data-kui` markup or its runtime
   stamps, `vendor/kuinetic/`, a `kuinetic*.js` script, the `kuinetic` package or subpath
   imports, or `window.__kuinetic`.
2. **Present: use its attributes.** Express every effect the catalog names as `data-kui`.
   Do not hand-write CSS or JS for an effect it provides, and do not add GSAP, Motion,
   AOS, Animate.css or any second animation library for something it covers. Keep
   accessible component primitives such as Base UI for focus, dismissal, and gestures.
   Give each animated property one owner. Keep component motion where interruption or
   live gesture tracking depends on it.
3. **Extend before escaping.** Compose effects with commas, sequence them with `at:`,
   name repeated compositions with `data-kui-define`, retarget with `target:`, and use
   `tween`/`tween-from` for supported properties outside a named preset before writing
   custom code. Use the [tween property list](references/catalog.md#generic-tween) for
   transforms, opacity, filters, colors, radius, dimensions, SVG geometry, and CSS custom
   properties.
4. **Fall back to native CSS.** Use transitions, `@keyframes`, `@starting-style`,
   View Transitions, or scroll-driven `animation-timeline` behind `@supports` when
   kUInetic is absent or cannot cover the behavior.
5. **Use WAAPI for programmatic control.** Reach for an existing JavaScript animation
   library only when CSS and WAAPI cannot cover the behavior. Propose adding kUInetic
   only when the surface needs several of its effects and a new dependency is in scope;
   never for one effect.
6. **Check the installed version.** Check the shipped bundle before using options such as
   `stagger-ease:`, `root-margin:`, or tween `offsets:` ([catalog](references/catalog.md) → Version lag).

## Implementation Defaults

### Timing And Easing

- Keep preset defaults that satisfy these rules (entrance 600ms `ease-out`, hover 220ms,
  press 120ms, counters 1600ms). Reuse project tokens that satisfy the same rules.
- Without kUInetic, tokenize 100–150ms for immediate feedback, 150–300ms for routine
  state changes, 300–500ms for overlays or view transitions, and 500–800ms for a focal
  entrance. Use the specific recipes below where provided.
- Use authored easing for ordinary state changes. Enter with `ease-out`, `expo-out`, or
  `quart-out`. Use `ease-in-out` between on-screen states. Reserve `linear` for continuous
  rotation, progress, and scrubbing. Keep `ease-in` out of UI motion: it starts slow,
  delaying the moment the user is watching.
- Give authored exits `ease-out` and about two-thirds of the entrance duration.
  Override `pop-out`'s default `back-in` with `pop-out duration:400ms ease:ease-out`
  after a 600ms entrance. Override `toast-slide-out`'s default `ease-in` with
  `toast-slide-out duration:280ms ease:ease-out` after a 420ms entrance. The toast
  pair defaults to 420ms in both directions.
- The `*-open` presets, such as `fade-open` and `pop-open`, share one `duration:` for
  both directions (240ms by default). For separate timings on a dialog or popover,
  compose separate runtime effects where supported or use state-specific CSS with
  `@starting-style`.
- Use `erase:delete` for UI text. The typewriter's `erase:scatter` hardcodes `ease-in`.
- Use a zero-bounce spring seeded with live release velocity for drawers, cards, and
  layout when gesture continuity requires it. kUInetic's `spring(...)` easing is a
  timed curve. Reserve visible overshoot for small, rare confirmations such as a badge
  or count bump. Keep layout and page-level motion free of overshoot.
- Use 8–24px for ordinary translated entrances, including kUInetic presets. Use opacity
  alone when it communicates the state. Reserve longer travel for edge-attached surfaces
  that must clear the edge or directional view changes whose path conveys navigation.

### Staggering

- Stagger only siblings that read as a list or grid. Keep unrelated hero elements and
  frequently used or keyboard-opened controls together.
- Use 30–90ms steps and cap total start delay at 600ms. Use `spread:` for unknown-length
  lists. Vary gaps by importance with `stagger-ease:` when the installed version supports it.
- Share one activation with `data-kui="fade-up target:'.card' cascade:60ms"` on the parent.
  A wrapper with `data-kui="cascade:60ms"` sets delays for children with their own triggers.
- Split text: keep kUInetic's unit defaults (chars 30ms, words 90ms, lines 160ms).
  Prefer lines or words for headlines; chars only for short display text.
- Use `cols:` with `order:center` only when the grid reads two-dimensionally.

### Scroll Reveals

- Keep initial-viewport content visible from first paint, including the hero heading
  and LCP image. Reuse one reveal treatment across below-fold elements that earn it.
- Reveal content once with `on:enter`, `ease-out`, and 10–30% visibility
  (`threshold:10%` through `threshold:30%`, default `0%`). Reserve `enter/leave` for decoration.
- Keep content visible if scripts fail. With kUInetic, use the fail-open
  `<html data-kui-cloak>` for eligible reveals. For custom JS, add the hidden-state class
  only after the reveal is ready. For CSS-only reveals, use a complete animation that
  restores visibility independently. Keep the hidden state out of base CSS. `@supports`
  alone does not fail open: it stays true when scripts fail.
- A hidden element (`display: none`, a closed `<dialog>` or popover) cannot trigger a
  visible entrance while closed. Use the `*-open` family or `@starting-style` for opening.

### Pinned And Scroll-Linked Sections

- Trigger (time-based, plays on enter) by default. Scrub (`timeline:view`, `scroll`, `pin`)
  only when scroll position is the meaning: progress, scrollytelling steps, before/after.
- Each pinned viewport of `distance:` must deliver a new step. Budget 1–2 viewports per
  idea; long pins read as broken scroll.
- Clear fixed headers once with `--kui-pin-offset` on `:root`, not per pin.
- Animate inside a pin with `timeline:pin`; a `view` timeline stalls while pinned.
- Size pinned and stacked content to the visible viewport, fixed bars included. Test
  touch scrolling on phones and short viewports. Consult `ui-ux-design` when installed
  for the checks in `ui-loop.md` (section 7) and `chrome-mobile-test-matrix.md`.

### Phones Keep The Motion

- Never drop motion on narrow screens or touch. Gate literal hover on
  `(hover: hover) and (pointer: fine)`. Provide the tap, focus, or scroll-entry equivalent
  on touch and narrow screens. Use width gates only to swap motion variants, never to
  drop an effect to a static fallback. Only reduced motion turns motion off.
- Rework a wide 3D carousel into a vertical or single-row one. Play a pointer trail
  along a scripted path when the section enters view.

### Reduced Motion

Consult `ui-ux-design` when installed for the accessibility checks in `ui-loop.md`.

- Apply reduced motion per effect and keep its visible result. Settle spatial, continuous,
  parallax, pinned, autoplaying, and scroll-linked motion into the visible end state.
  Keep direct pointer tracking and settle immediately on release. Use brief opacity feedback
  only where the effect's policy permits it. Follow the instant feedback rules in the table.
  Never strand an element at its from-state (`opacity: 0`, offset).
- In kUInetic, the strictest policy wins across the whole attribute, including `target:`
  groups. Put effects that need different policies on separate elements.
- kUInetic applies its resolved policy automatically ([catalog](references/catalog.md) →
  Reduced Motion). CSS settles disabled effects into a visible resting state. JS effects
  can skip playback, and some still install a static state or keep controls working.
  Tighten one element with `rm:` and keep policy overrides in the attribute.
- A disabled spinner or skeleton shimmer still needs a non-motion loading signal: text,
  `aria-busy`, or a static placeholder.
- Do not hang logic on `animationend` or `kui:start`. kUInetic still emits `kui:finish`
  (`reason: 'reduced-motion'`) for skipped effects; hand-written code must too.
- JS-driven motion reads `matchMedia('(prefers-reduced-motion: reduce)')` and listens
  for its `change` event. kUInetic's CSS responds live, but its JS policy is a startup
  snapshot: to honour a mid-session change, the app tears the animator down and recreates
  it with fresh capabilities (`capabilities: detect(true)`).

## Micro-Interactions

Use these recipes when motion serves the interaction. Keep focus indication, input
acknowledgment, and state feedback immediate across input methods. Check relevant states
and consult `ui-ux-design` when installed for `components-and-states.md`. Tokenize a duration
per interaction. Remove optional movement from frequent interactions, including routine
mount-time counters.

| Interaction | What moves | Duration / easing | Reduced motion | kUInetic | Without kUInetic |
|---|---|---|---|---|---|
| Hover | 2–6px lift, tint, underline, or sheen | 150–220ms `ease-out` | Shortened; color change stays | `lift` `lift-shadow` `pop` `underline-slide` `shine-sweep` `border-glow` | `transition` on `translate`/`background-color` inside `@media (hover: hover) and (pointer: fine)` |
| Press / active | Scale to 0.96–0.98 or 1–2px down | 80–120ms in, ~150ms release, `ease-out` | Instant | `press-depth`; `ripple` for centered click feedback, with `origin:pointer` for pointer-origin feedback | `:active { scale: 0.97 }` with a short transition |
| Focus-visible | Ring appears; optional grow | ≤150ms `ease-out` | Ring shown at once | `focus-ring-grow`; the hover presets in this table also respond to `:focus-visible` | `:focus-visible` outline plus `outline-offset` transition |
| Loading | Spinner rotation, shimmer, indeterminate bar | Show after ~300ms; rotate 700–1000ms `linear` | Static placeholder plus text | `spinner` `spinner-dots` `spinner-ring` `skeleton-shimmer` `progress-indeterminate` | `@keyframes` rotate; delayed reveal via class |
| Loading → content | Content fades in where the skeleton was | 200–300ms `ease-out` | Instant swap | Start `skeleton-to-content` on the content with `kui.activate(el)` when data lands. Use `placeholder:'.skeleton'` to let the preset hide matching siblings, or replace the skeleton through application state | Opacity transition on a `data-loaded` attribute |
| Success | Check draws or label fades in, holds | 200–400ms `ease-out` | Instant | `validate-check` `checkmark-draw` `badge-pop` | `stroke-dashoffset` keyframes |
| Error | One small horizontal shake | 300–500ms, once | No shake; icon, message, color | `shake-error` (`data-kui-on="invalid"`) `validate-shake` | `translate` x keyframes, ≤ 6px |
| Toggle / switch | Thumb slides; track color crossfades | 150–250ms `ease-in-out` | Instant; position still shows state | `toggle-morph` (checkbox + `.kui-track > .kui-thumb`) `checkbox-draw` `radio-fill`; `hamburger-to-x` `plus-to-minus` keyed to `aria-expanded` | `:checked ~ .track` transition on `translate` |
| Counter / ticker | Number counts to its value, with a bump on rare confirmations | Count 800–1600ms `ease-out`; bump 200–300ms `back-out` | Final value shown | `count-up` `count-currency` `count-percent` `count-compact` `odometer-roll`; `count-bump` for rare confirmations | rAF tween of the text with `font-variant-numeric: tabular-nums` |
| Copy to clipboard | Label or icon swaps to "Copied", holds 1–2s, reverts | 150ms fade in, ~100ms fade out, ease-out both ways | Instant swap; the app keeps "Copied" visible for the hold | The app owns a visible "Copied" status for the hold period; `copy-confirm` (`data-kui-on="manual"`, `kui.activate(label)` after `writeText()` resolves) is extra animation only, since under reduced motion it runs in ~1ms and ends hidden | Toggle a `data-copied` attribute and transition opacity |
| Optimistic UI | Result applies at once; list items move into place | FLIP 200–300ms `ease-out` | Instant reorder | `flip-reorder` `flip-filter` `flip-sort` | FLIP with `translate`, or the View Transitions API |

Recipe rules:

- Count and copy confirmations announce through an `aria-live="polite"` region; the
  motion is not the announcement. kUInetic counters already expose the final value.
- Author counters with their final value as text, never `0`.
- Show a copy or optimistic failure as visibly as the success: revert the change, then
  give the error state its own motion and message.
- `submit-to-spinner-to-check` can start on submission with `start:submit` and still
  advances on fixed timers. Drive real request state yourself.
- Reserve `heart-burst`, `confetti-burst`, and other celebration effects for meaningful
  milestones. Consult `ui-ux-design` when installed for `delight-and-motion.md`.

## Implementation Anti-Patterns

- Hand-writing an effect kUInetic already provides, or loading a second motion library
  beside it.
- Incidental layout animation from `width`, `height`, `top`, `left`, or margins.
  Use transform, opacity, FLIP, or View Transitions for general view swaps and reorders.
  For deliberate expansion, use measured height (`accordion-height`) or
  `grid-template-rows: 0fr → 1fr`. For the grid, use one inner child with
  `min-height: 0; overflow: hidden` and keep collapsed content out of the focus order
  with `inert` or an equivalent. Profile deliberate filter, shadow, color, and radius effects.
- `transition: all`. It animates layout, theme switches, and properties nobody chose.
- Blocking input until motion ends. Keep rapidly reversible states interruptible.
  Prefer state transitions that reverse from their current value.
- Staggering results the user re-scans, including search results, table rows, and filtered lists.
- Scroll-driven motion on `scroll` listeners or per-frame `getBoundingClientRect()`.
  Use `animation-timeline`, IntersectionObserver, or kUInetic timelines.
- Content hidden in base CSS until a script runs, with no fail-open path.
- A spinner that flashes for operations under ~300ms, or a spinner as the only loading
  signal under reduced motion.
- Counters without tabular numerals, so the width jitters while counting.
- Scroll-jacking: replacing native scroll speed.
