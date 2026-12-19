---
name: design-board
description: Use when a host exposes design commands for a revisioned board or screen.
---

Read the current revision and stable screen or item IDs before writing. Use the board arrangement
command to move or scale a screen, image or note. Use the viewport command to change responsive
layout without changing its frame on the board. Create a screen from validated HTML, duplicate one
to keep its handles while re-targeting hotspots, or explore several side-by-side directions at once.
Removing a screen also removes its hotspots and component instances, reassigns or clears the start
screen, and needs explicit approval.
Use the grid and guide commands to replace a
screen's layout grids and ruler guides; both lists are optional and an empty list clears them.

Inspect published element handles before requesting a patch. A text edit replaces one leaf with
escaped text. Use the layout allowlist for spacing edits. Prototype links describe navigation,
back or one overlay. They do not execute page scripts.

Make a linked component when content should be kept in sync across screens. Prefer an explicit
override to duplicating the component. A definition may carry HTML with `data-prop` slots and
declare each slot as text or boolean; set per-instance values instead of editing the materialized
markup. Detach when an instance should keep its current materialized value but no longer follow
later definition edits.

If a write is stale, read again and reevaluate the user's intent. Do not resend it with a guessed
revision. To restore, list and diff the checkpoint, then request approval for the exact board,
checkpoint and revision. Do not report a restore before the confirmed tool returns success.

Exports return an opaque artifact reference. For markup, use full-page CSS coordinates and the
returned scale. A truncated capture does not cover the page beyond its reported height.
