---
"@jini-ai/canvas": minor
---

Add vector board items and boolean path operations. `design.vector.create` adds an SVG path item with optional fill and stroke, and `design.vector.boolean` combines operands through the new `CanvasPathOpsPort`, replacing them with the result in the same checkpointed write. The new `@jini-ai/canvas/adapters/paper` entry implements the port with paper.js for headless Node use.
