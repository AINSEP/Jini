---
"@jini-ai/cms": patch
---

The post template preview now renders an unsaved byline and featured image when the request body carries `author`, `showAuthor` or `featuredMediaId`. `PostPreview` takes an optional `pendingFields` prop that posts them with the body; a host passes it, counts those fields in `contentDirty` and resubmits the form when they change.
