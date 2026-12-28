---
name: design-board
description: Use when a host exposes design commands for a revisioned board or screen.
---

Read the current revision and stable screen or item IDs before writing. Use the board arrangement
command to move or scale a screen, image or note. Use the viewport command to change responsive
layout without changing its frame on the board.

When advertised, use `design.screen.create` to add an HTML screen and
`design.screen.duplicate` to make one linked variation. Use `design.screen.explore` with
`count` from 1 to 6 to place a batch beside the same source in one write. Read `revision` and `screenRevision` from
`design.screen.elements` before copying. For duplicate, supply both coordinates when placing a card explicitly.
Request outgoing hotspot copies with `links: 'copy'` or redirect self-links with `links: 'self'`
when the user wants those links on the new screen.

Use `design.screen.remove` when the user wants to move a screen to Trash. Read both revisions
from `design.screen.elements` and let the executor ask for confirmation. Removal clears
the screen's incoming and outgoing hotspots and component bindings. If it was the start screen,
choose a new start only when requested. Expired approval or a changed revision requires a fresh
request. To recover the screen and its references, request a separate checkpoint restore.

Use `design.screen.setGrid` and `design.screen.setGuides` to save screen alignment metadata
in document CSS pixels. Send the complete list with the current board revision and stable
screen ID. Send an empty list to clear the settings. Ruler visibility is a host display toggle.

Use `design.screen.lint` after editing to check markup, inline token drift and hotspot
references. Read coverage before interpreting an empty findings list. Scan-only hosts
check handled source. When contrast ran, use `contrast` findings to adjust text and
background colors. Review `contrast-unknown` manually on the rendered screen. Use `coverage.audit`
to see whether an automated accessibility audit ran. Review each reported rule
and its handle when available.

Use `design.screen.elements` to find published handles. Use `design.screen.inspect` to read one
handle’s authored inline CSS, token references, handled ancestry and explicit component props
before requesting a patch. When `measurementCoverage` is `computed`, use the returned document
CSS-pixel box and computed styles to verify layout. With `unbound`, report authored values.
Treat literal token matches as suggestions and use the returned revision
for a subsequent edit. A text edit replaces one leaf with
escaped text. Use the layout allowlist for spacing edits. Prototype links describe navigation,
back or one overlay. Keep the hotspot ID when replacing a link. Click and hover are unique
per handle. Use one after-delay link per screen and include its delay in milliseconds.
Include direction only for slide and push.

Use `design.screen.layout` to read container mode, child sizing and authored declarations.
With the returned revision, use `design.screen.setLayout` to choose a stack, grid or block
reset. Send only `child` for hug, fill or fixed sizing when the element’s display should
stay as authored. Columns and explicit rows each support 1–24 equal tracks.
The React layout panel refreshes the measured box once the host publishes the saved
revision. A conflict leaves the form draft available for review before resubmission.

Make a linked component when content should be kept in sync across screens. Prefer an explicit
override to duplicating the component. A definition may carry HTML with `data-prop` slots and
declare each slot as text or boolean; set per-instance values instead of editing the materialized
markup. Detach when an instance should keep its current materialized value but no longer follow
later definition edits. HTML component writes require a host source analyzer. If it is missing, use a
text component or have the host add the analyzer. For a swap slot, set its value to a different board-local component ID without handles or swaps. Target edits update all instances using that target. Use `design.component.resetProps` with the
names of slots that should inherit the definition again. Use text overrides for text components
and named properties for HTML components. Detach to edit saved component content directly.

Read `design.component.list` for a linked instance's selection and available rows. Use
`design.component.setVariant` with a complete key from the matrix, or use `key: null` for the
base. Existing slot overrides still apply. Before removing a row, switch any instances using it
to another row or the base, or detach them if they should keep their current HTML.

If a write returns `canvas.revision.stale`, `canvas.screen.stale` or `canvas.commit.conflict`,
read again and reevaluate the user's intent. For `canvas.screen.missing`, check the screen ID against the current board.
For `canvas.document.unsafe`, repair the markup around published handles before editing.
For `canvas.input.field`, correct the named field. Do not resend a stale write with a guessed
revision. To restore, list and diff the checkpoint, then request approval for the exact board,
checkpoint and revision. Do not report a restore before the confirmed tool returns success.

Exports return an opaque artifact reference. Use `design.export.svg` when advertised and
provide the screen ID and current board revision. Label the result **Screen snapshot SVG**. The browser adapter supports static text, basic layout, solid paint and embedded PNG/JPEG. If it reports `canvas.export.unsupported`, use PNG for that screen.
Use **Drawing SVG** for a separate sketch export. For markup, use full-page CSS coordinates and the
returned scale. A truncated capture does not cover the page beyond its reported height.

Use **Export drawing SVG** in the sketch editor when the host offers it. Its path geometry
represents the drawing. Refer to HTML screen exports as **Screen snapshot SVG**.

Use `design.screen.setConstraints` with the current board revision for independent horizontal
and vertical pins on an absolute element. Use relative positioning on the intended parent to
establish its CSS containing block. When resetting constraints, send static or relative positioning
without axes. Check anchors in `design.screen.layout` and use measured boxes when available.

Use smart motion when two screens share up to eight unique, non-overlapping
element handles. Keep the handles identical on both screens. Smart falls back
to dissolve if it cannot isolate the shared regions. The player honors reduced
motion and can play links immediately.

For interactive playback, the host can mount `@jini-ai/canvas/prototype` with
its authorized snapshot, offline document resolver and handle measurement
binding. Click and hover links use the measured handle boxes. Timed links use
the first stored timer for the active screen. The player pauses, with a coded
error, if automatic navigation revisits a screen.
