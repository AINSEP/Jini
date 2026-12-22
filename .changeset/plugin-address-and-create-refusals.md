---
'@jini-ai/agent-plugins': patch
'@jini-ai/cms': patch
---

A plugin update that changes its MCP server address or sign-in mode now reaches sites where nobody has edited or signed in to that connection. Saving a menu without `expectedVersion` answers 400 naming the field, instead of a "modified concurrently" 409. Creating a post or page with an HTML body answers 400 naming the call that stores it, instead of 201 with an empty body.
