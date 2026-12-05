# Chrome Mobile Test Matrix

Use this reference only for an existing or implemented web surface when responsive
behavior can be observed in a verified browser session. It expands the general
mobile checks in `ui-loop.md` into a repeatable Chrome/Chromium bug sweep; it is not
standing context for design specs, native apps, or non-rendered work.

Despite the name, this file's sweep is not width-only or mobile-only. The **Required
Viewport Matrix** below exercises narrow-width mobile breakpoints; the **Short
Viewport Height Sweep** exercises the separate axis of reduced browser **height** at
normal-to-wide desktop widths. Run both when applicable — a surface can pass every
mobile-width check and still stretch or blow out at a short desktop height, and vice
versa.

This is a whole-page mobile check, not only a navigation/forms checklist. Run **Page
And Layout** for every applicable route to verify the first-view message, hierarchy,
content flow, typography, imagery, density, and overflow. Run the navigation, forms,
overlays, and sticky/fixed sections when those patterns exist.

## Preconditions And Browser Identity

1. Run the `browser-live-analysis` preflight and continue only when
   `browser_automation = enabled`.
2. Start the project with its normal local command and open the target route through
   the configured browser provider.
3. Select Chrome or Chromium when the provider exposes a browser-engine choice.
   Record the engine actually used. If Chrome/Chromium cannot be selected, run the
   available browser pass when useful but label the result `CHROME_NOT_VERIFIED`.
4. Keep console and failed-network-request evidence available throughout the pass.

Chrome responsive emulation does not prove physical-device behavior, mobile Safari,
safe-area handling on notched hardware, soft-keyboard effects, or real touch and
performance characteristics. Call out any of those that still require a device pass.

## Required Viewport Matrix

Use project-defined supported devices when they exist. Otherwise test this default
portrait matrix:

| Profile | Viewport | Purpose |
|---|---:|---|
| Narrow phone | `320 × 568` | Exposes minimum-width overflow, wrapping, and cramped controls |
| Common Android | `360 × 800` | Exercises a common narrow Android layout |
| Common modern phone | `390 × 844` | Primary contemporary phone composition |
| Large phone | `430 × 932` | Exposes over-wide content, spacing, and stretched mobile layouts |

Also test:

- one landscape viewport, default `844 × 390`, when the surface contains navigation,
  forms, media, drawers, modals, or sticky/fixed controls
- `breakpoint - 1`, `breakpoint`, and `breakpoint + 1` around every breakpoint changed
  by the task
- one normal desktop viewport after the mobile fixes as a regression control

For each applicable route and viewport, hard-reload, wait for the stable rendered
state, capture the first viewport and full-page state when useful, then interact with
the controls rather than judging from a screenshot alone.

## Short Viewport Height Sweep (Desktop, Laptop, Embedded)

The mobile-width matrix above does not exercise a distinct failure class: layouts
that break when viewport **height** shrinks at normal or wide **desktop** widths.
This happens on real laptops with a short usable browser height (tall OS chrome,
small screens, split-screen or tiled windows), maximized-but-short browser windows,
and any embedded surface (iframe embed, Electron panel, in-app browser) that is
desktop-wide but not desktop-tall. It is an easy blind spot because desktop QA
defaults to one tall, wide window and rarely revisits the height axis.

The signature defect is a `100vh`/`100dvh`/`100svh` section, a `height: 100%` chain,
a flex or grid track with an unclamped intrinsic height, or JS that computes height
from `window.innerHeight`, an aspect ratio, or canvas/video sizing and was only ever
observed at a tall height. When the real height shrinks, these can invert or compound
instead of degrading gracefully, producing an element many times taller than the
viewport instead of one that is correctly capped or made to scroll.

Run this sweep whenever the task touches `vh`/`dvh`/`svh` units, `height: 100%`
chains, sticky/fixed positioning, aspect-ratio-locked media, or any JS that reads
viewport or window height — and as a general regression check on any page carrying
those patterns, even when the current task did not intend to touch them.

| Profile | Viewport | Purpose |
|---|---:|---|
| Short narrow desktop | `900 × 700` | Smallest common desktop-class width paired with a reduced height |
| Short laptop window | `1280 × 720` | Common real-world "maximized but not tall" laptop window |
| Very short height | `1440 × 500` | Split-screen, tiled window manager, or embedded panel |
| Extreme short height | `1920 × 373` | Stress case for `vh`/height-cascade blowouts |
| Wide and short | `2560 × 600` | Ultrawide monitor with a short usable browser height |

For each row, hard-reload, wait for the stable rendered state, and compare the
rendered full-page height against the viewport height. Flag any element whose
rendered height grows as the viewport height shrinks — that direction of growth is
the signature of the bug, not legitimate content, and is not fixed by eyeballing a
single tall-window screenshot.

## Checklist

Record each item as `PASS`, `N/A`, or a defect with route, viewport, state, evidence,
and intended correction.

### Page And Layout

- [ ] No unexpected horizontal scrolling, clipped content, off-canvas text, or
      element wider than the viewport.
- [ ] The first viewport still explains the page or current task and keeps the
      primary action discoverable without crowding.
- [ ] Headings, body copy, labels, badges, prices, and buttons wrap without collision,
      truncation, or isolated words that materially weaken the composition.
- [ ] Grids, cards, tables, code blocks, carousels, and media choose an intentional
      stack, scroll, crop, or alternate mobile treatment.
- [ ] Images remain sharp, correctly cropped, and proportionate; no important subject
      or product detail disappears at the mobile crop.
- [ ] Section spacing and content density remain coherent at all four widths rather
      than merely fitting inside them.
- [ ] No section's rendered height balloons as viewport height shrinks at the Short
      Viewport Height Sweep rows; `vh`/`dvh`/`svh` sections, `height: 100%` chains,
      and JS-computed heights degrade or scroll instead of stretching far beyond the
      visible viewport.

### Navigation

- [ ] The mobile navigation trigger is visible, labeled, reachable, and large enough
      to operate without hitting adjacent controls.
- [ ] The menu opens and closes through every supported path: trigger, close control,
      backdrop, Escape, route selection, and browser navigation where applicable.
- [ ] Opening the menu applies the intended background scroll lock; closing it
      restores scroll position and focus without leaving stale overlays.
- [ ] Long navigation labels, account controls, locale selectors, and nested items fit
      or scroll without hiding the exit path.

### Forms

- [ ] Labels, help text, required indicators, values, and validation messages remain
      visible and associated with the correct controls.
- [ ] Inputs use appropriate types and do not create unintended zoom, clipping, or
      horizontal movement when focused.
- [ ] Focused controls and the primary submit action remain reachable when the viewport
      height is reduced. Treat soft-keyboard behavior as requiring a real-device pass
      when browser emulation cannot reproduce it.
- [ ] Error, disabled, loading, success, and resubmission states do not change the
      layout in a way that hides the error or action.

### Modals, Drawers, Menus, And Overlays

- [ ] Dialogs, drawers, sheets, popovers, and menus fit within the current viewport
      and keep their title, content, and close or confirm actions reachable.
- [ ] Long overlay content scrolls in the intended container without trapping the page
      at an unreachable position.
- [ ] Background scroll lock, focus containment, focus return, backdrop behavior, and
      layering remain correct at each relevant width.
- [ ] Tooltips or hover-only disclosures have a touch-accessible alternative.

### Sticky And Fixed Elements

- [ ] Sticky headers, bottom navigation, cookie banners, chat widgets, and floating
      actions do not cover content, validation messages, or each other.
- [ ] `100vh`/`100svh`/`100dvh` sections account for persistent headers and controls
      and do not strand content below an unreachable fold.
- [ ] Sticky behavior starts and ends at the intended boundaries without jitter,
      overlap, or unexpected stacking-context failures.
- [ ] Safe-area-dependent placement is either verified on suitable hardware or
      explicitly left for a device pass.

### Interaction, States, And Stability

- [ ] Critical actions work through touch-style clicks and do not depend on hover.
- [ ] Loading, empty, error, success, long-content, and realistic-data states preserve
      the mobile layout and keep recovery actions visible.
- [ ] Resizing across breakpoints and rotating to the landscape check does not leave
      stale menu, modal, scroll-lock, or layout state behind.
- [ ] Reduced-motion mode preserves meaning and removes motion that becomes distracting
      or expensive on the mobile viewport.
- [ ] No new console errors, failed requests, obvious layout shifts, janky scrolling,
      or slow blocking media appear during the tested path.

## Completion Evidence

Before claiming mobile or short-viewport-height verification:

1. Re-run every viewport and state affected by a fix.
2. Re-run the desktop control viewport.
3. Re-run the Short Viewport Height Sweep for any fix touching `vh`/`dvh`/`svh`
   units, `height: 100%` chains, sticky/fixed positioning, aspect-ratio-locked
   media, or JS height calculations — do not claim this defect class fixed from a
   single tall-window screenshot.
4. Record the routes, viewport profiles, browser engine, interactive paths, defects
   fixed, remaining `N/A` or device-only items, and representative screenshots.
5. Treat any unresolved issue that blocks navigation, reading, form completion, or a
   primary action as a failed mobile pass rather than a cosmetic advisory.
