---
"@jini-ai/cms": patch
---

The public `/m/<id>/original` route now serves the stored bytes of pictures (JPEG, PNG, GIF, WebP, AVIF) with their sniffed content type, under the same member and trash checks as before. Those bytes keep whatever metadata the upload carried, including camera location.
