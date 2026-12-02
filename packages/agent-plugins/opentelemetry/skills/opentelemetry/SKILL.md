---
name: opentelemetry
description: Connect the site's traces to an OpenTelemetry backend such as Grafana Cloud or Honeycomb. Use when the person says "set up OpenTelemetry", "send traces to Grafana", "connect Honeycomb", "add tracing" or "add observability", or asks whether tracing is working.
---

# OpenTelemetry (Grafana Cloud, Honeycomb…)

The host exports traces through the OpenTelemetry provider plugin, `observability-opentelemetry`, to any
OTLP/HTTP endpoint. This plugin only knows how to set it up; it holds no key and runs no code.

It is part of `observability-opentelemetry` and turns on and off with it: there is no separate switch for this plugin.

## Set it up

1. Check status: provider status with `{pluginId:"observability-opentelemetry"}`.
   - Not listed: the provider plugin is not installed. Say so in one line; inspect the installed plugin list to see what is.
   - `enabled: false`: offer to enable the plugin with confirmation.
   - `usedByThisSite: false` with a `keyId`: ask "Use the saved OpenTelemetry key for <site>?".
     Yes → apply the saved project key to this site with `{keyId, use:true}`. To use a different key, open the card;
     it saves for this site only when other sites use the project key.
   - `configured: true`: say it is already connected. Open the card again only if they ask to change it.
2. If no key is saved for this site, call the host-provided saved-key reuse picker FIRST. Only after
   **Enter a new key** (or if the picker tool is unavailable), say what the card is for, then open it:
   open the secure connection card.
3. What goes in each field:
   - **Grafana Cloud:** your stack → OpenTelemetry → Configure. Endpoint like
     `https://otlp-gateway-prod-us-east-0.grafana.net/otlp`, Username = the instance ID (a number),
     Token = the access-policy token it creates. The host builds the Basic auth header; no base64 by hand.
   - **Honeycomb:** endpoint `https://api.honeycomb.io`, Username and Token blank, Extra headers
     `x-honeycomb-team=<ingest API key>` (Honeycomb reads its key from that header).
   - **Anything else:** its OTLP/HTTP base URL; traces go to `/v1/traces` under it.
4. After it saves: the key is saved to your project; no site uses it yet. Ask the result's
   `ask` ("Apply this OpenTelemetry key to <site>?"). Yes → apply the saved project key to this site with `{keyId, use:true}`;
   it applies now. If the result says `appliesAt: "restart"`, offer restart the site.
   No → it stays saved for later. An already-attached or site-only save applies now.

## Reuse a key first

<!-- owner decision 2026-11-30: reuse keys first through host-provided capabilities so this plugin stays portable. -->

When a task needs a saved key and no key is saved for this site, call
the host-provided saved-key reuse picker FIRST. Its picker lists Shared Keys and keys saved on other sites
and includes **Enter a new key**. Open the secure connection card directly only if
the host-provided saved-key reuse picker is unavailable. Never tell the person to create a new token before
they have seen the picker. Give key-creation steps only after they choose **Enter a new key**,
or if the picker tool is unavailable. The new-key card instructions below apply only then.
Keep working keys and browser sign-in flows; this rule applies to secure credential cards.

## Rules

- Never ask for a token in chat and never put one in any tool argument. The card is the only way in.
- Changing the endpoint or username needs the saved token and extra headers entered again; the card says so if they try.
