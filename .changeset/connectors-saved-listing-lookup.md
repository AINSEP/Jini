---
"@jini-ai/connectors": patch
"@jini-ai/core": patch
"@jini-ai/mcp": patch
---

A saved connector that is signed out keeps its sign-in button after a reload. Only a connector with a catalog name is looked up in the catalog; a connection id is never sent. To keep that name in the hosted store, add a nullable `catalog_listing_id` text column to the external MCP servers table and pass `keepsListingId: true`; without it, the button is built from the saved address.
