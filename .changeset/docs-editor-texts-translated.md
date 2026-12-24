---
"@jini-ai/office": patch
---

The document editor now sends every text it shows through `translate`, including the link, find, page setup, footnote, comment and slash menu texts, the word count and the page break label. The loading text of a library image shows the image name. Some keys carry `{names}`, such as `{count} words` and `Heading {level}`. The editor fills any that `translate` leaves in its result.
