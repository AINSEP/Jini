---
"@jini-ai/cms": patch
---

A media upload whose last database write fails no longer leaves a broken item in the library. Bytes used by other media are kept. Pass the optional `referenceProbes` upload dependency if the host uses stored files outside the library.
