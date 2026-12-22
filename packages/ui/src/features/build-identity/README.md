# build-identity

Warns a person when their open tab runs older code than the server it talks to.

Entry: `@jini-ai/ui/build-identity` — `StaleBuildNotice`, and `useBuildIdentity` for hosts that draw
their own notice.

## Wiring

The server answers `{ "buildIdentity": "<opaque string>" }`, uncached
(`@jini-ai/http-kit/build-identity` does this). The app mounts the notice once:

```tsx
<StaleBuildNotice source="/api/build-identity" placement="top" />
```

`source` may instead be a fetcher, `({ signal }) => Promise<string>`, for hosts that need their own
headers or transport.

## Behaviour

- The first successful read is the tab's baseline. A deployment that happens between page load and
  that first read is not detected.
- It reads again on window focus, when the tab becomes visible and when the network returns. It does
  not poll.
- A failed or malformed read is "unknown" and never reports stale. After a change was already seen,
  a failed read keeps it.
- Dismiss hides the notice for that server identity only.
- The tab reloads only when the person clicks Reload.
- Styling comes from the host's `.jini-toast` rules, as for `Toast`.
