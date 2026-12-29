---
"@jini-ai/admin": patch
---

- `redirectLegacyHashUrl` takes an opt-in `fromAnyPath`: an old `#/…` link then redirects from any
  path, not only the bare base. Turn it on only if the host never uses `#/…` as an in-page fragment.
- Navigation events are built with the injected window's `Event` constructor, so a window from
  another realm (a test DOM, a frame) accepts them.
