---
'@jini-ai/admin': patch
'@jini-ai/ui': patch
'@jini-ai/cms': patch
---

A failed save in the media providers tabs (`@jini-ai/ui` and `@jini-ai/admin`) now shows the reason after the label, and so does a failed load, scan or save in the project locations tab.
Saving settings for a media provider that has no stored key is still refused, and the message now names
the provider and says it needs a key.
