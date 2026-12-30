---
"@jini-ai/core": minor
"@jini-ai/mcp": minor
"@jini-ai/server": minor
---

Approval cards follow one rule by name: deletes, payments, and anything sent or posted to other people.

- No card for comment moderation, message labels and read marks, saving drafts, publishing the site's
  own content by tool name, or turning a renewal off.
- Approving, unapproving, rejecting, resolving or moderating an email, message or DM still asks: it can
  release or answer a held message.
- A browser button labelled "Publish page" or similar still asks, because the button can be on any site.
- A host can pass `isKnownFreeCall` to drop the spend card for one call it has verified buys nothing.
- `classifyToolCallApproval` accepts `knownFree` and `connectedTool`.
