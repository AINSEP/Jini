---
"@jini-ai/ui": patch
---

The simple key form's saved line now reads "Key saved for X · model" when a model is chosen, not
"Connected to X · model". A stored key is not tested when the page loads, so "Connected" could be
wrong for a key that has since been revoked; the line only says what is stored.
