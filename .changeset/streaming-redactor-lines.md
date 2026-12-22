---
"@jini-ai/core": minor
---

`createStreamingRedactor` takes `lines: true`, for output that may never end: each finished line is redacted and returned straight away, and a line longer than `maxHold` is cut with a visible `[cut]` marker. The default is unchanged.
