---
'@jini-ai/integrations': minor
---

OpenAI image dispatch takes two optional host limits: `imageAssetOrigins` restricts where returned image URLs may be downloaded from, and `requireKnownImageBytes` rejects bytes that are not PNG, JPEG or WebP. JPEG and WebP results are now saved with their own extension instead of `.png`.
