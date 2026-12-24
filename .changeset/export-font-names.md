---
"@jini-ai/file-processor": patch
---

Exporting rich HTML no longer fails or garbles fonts whose name has a space. PDF export with Courier New or
Times New Roman used to fail, as did an unquoted unknown name such as `Nonexistent Sans 3`, and now draws the
matching font or the default one. A font list uses its first name the PDF has. Word export wrote a quoted
name as `&quot`, in the body, header and footer; it now writes the name itself.
