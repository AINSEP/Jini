---
name: connectors
description: Find and connect MCP connectors for this workspace through the find_connector and connect_connector agent tools. Use when the person asks to connect an app, service or MCP server that is not already covered by an installed agent plugin; prefer verified remote connectors, and point Google Docs/Drive/Gmail at the google-workspace plugin and 1000+ SaaS apps at the composio plugin when the registry has no verified entry.
---

# Connectors

Two tools, in this order:

1. `find_connector({ query, includeCommunity? })` — read-only search of the MCP registry.
   It returns each listing's id, title, publisher, description, transport, URL, auth
   scheme, required header NAMES (never values) and whether the publisher is verified.
2. `connect_connector({ id } | { url })` — installs exactly one connector. This is a
   write and always needs the person's approval; the approval card shows the publisher,
   whether it is Verified or Community, and the URL.

## When to use them

Use `find_connector` when the person wants to connect something that is not already
available: "connect me to X", "can you use X", "add the X server". Search with the
product or task name first, then a narrower term if the page is large.

Call `connect_connector` only after the person has seen the result and chosen one:

- Prefer a **verified remote** connector. Only pass `includeCommunity: true` when the
  person asked for community/unverified results, and say that the publisher is not
  verified before offering it.
- If the result is `needs_auth`, hand the person the returned `authUrl` (or the card's
  Needs sign-in action) and wait. Do not retry in a loop.
- Never ask for an API key, token or client secret in chat. A connector that needs
  headers gets them from the host's own sign-in or settings screen.
- A local (stdio) connector is refused unless the host allows local connectors; do not
  work around that refusal.

## Prefer the existing plugin when it covers the app

The registry is not the first answer for everything:

- **Google Docs, Drive and Gmail** are covered by the existing `google-workspace`
  agent plugin. Suggest that plugin (its own sign-in) before a registry connector.
- **1000+ SaaS apps** (Slack, Notion, GitHub, HubSpot, Linear, …) are covered by the
  existing `composio` plugin. Suggest it when the registry has no verified entry, and
  never ask for a composio API key: it signs in through MCP OAuth.

When the registry has no verified entry for what the person wants, say so plainly and
offer those two plugins instead of connecting an unverified server.
