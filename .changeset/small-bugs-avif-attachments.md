---
"@jini-ai/daemon": patch
"@jini-ai/file-processor": minor
---

AVIF attachments: pass `convertImage: convertImageForModels` (from `@jini-ai/file-processor/metadata/image`, needs `sharp`) to the attachment routes to store AVIF pictures as JPEG or PNG, which the assistant can open. A picture that cannot be converted is refused with a message asking for a JPEG or PNG. Without a converter the file is stored as before and the assistant is told to ask the person for a JPEG or PNG.
