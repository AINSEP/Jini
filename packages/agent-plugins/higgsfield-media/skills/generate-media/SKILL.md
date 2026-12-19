---
name: generate-media
description: Generate images or video through Higgsfield and follow asynchronous jobs.
---

Enable this plugin and use its Connect Higgsfield card for browser sign-in. Use Integrations to discover the tools and give the connection only the grants needed. Use `execute_delegated_tool` with command `integration.listTools` and input `{}` and `execute_delegated_tool` with command `integration.call` to use the currently granted tools.

Discover available models and schemas. Use async generation and check status by job ID. Generation may spend workspace credits and needs native confirmation. After an ambiguous response, check existing jobs before starting another generation. Return the finished asset URL or direct the user to Higgsfield Assets. Keep credentials in browser sign-in and the host vault.
