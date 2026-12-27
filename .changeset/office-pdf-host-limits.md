---
"@jini-ai/office": minor
---

Add host-set PDF limits, off by default: `imageLimits.bytes` for signature images, `maxFields` per signing document and `maxFindTextChars` for `pdf.find_text`. A cut search result now says how many characters were left out. `imageLimits.width` and `height` are now optional.
