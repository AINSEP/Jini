---
"@jini-ai/core": patch
"@jini-ai/cms": patch
"@jini-ai/file-processor": patch
"@jini-ai/office": patch
"@jini-ai/agent-plugins": patch
---

Accept and read UTF-16 text files that start with a byte order mark, such as tab-separated CSV exports from spreadsheet apps and ad platforms. `detectUnicodeEncoding` in `@jini-ai/core/text` names the encoding.
