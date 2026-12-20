---
"@jini-ai/canvas": minor
---

Add board-local component swaps to HTML component slots. Declare a slot as `swap`
and set its instance value to the target component ID. The target contributes its
base defaults, and editing it refreshes every dependent screen in one revision.
Reset the slot to recover its authored markup. Hosts writing HTML components can
follow the source analyzer binding example in the canvas README.
