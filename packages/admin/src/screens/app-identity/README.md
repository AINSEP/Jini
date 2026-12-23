# app-identity (admin screen)

Settings screen for the app's name, icon and web address.

The host passes an `AppIdentityPort` (`load`, `save`, optional `pickIcon` for choosing or uploading
an icon) and binds it:

```tsx
<AppIdentity useAppIdentityHook={() => useAppIdentity({ port }, { t })} />
```

The port is read once on mount. The screen does not change the running app's window title, icon or
address; applying the saved values is the host's job.

No assistant tool covers this screen. A host that wants the assistant to read or change the identity
registers its own tool over the same `load` and `save`.

**Classes the host must style:** `jini-app-identity-page` (the screen's wrapper; cap its width) and
`jini-app-identity-icon` (the 64px icon preview). The rest are shared with the workspace screen:
`jini-page`, `jini-page-header*`, `jini-notice`, `jini-integrations-form`, `jini-form-measure`,
`jini-save-error`, `jini-save-success`. A failed load draws the admin kit's optional
`LoadFailureNotice` component (with `@jini-ai/ui`'s, also import `@jini-ai/ui/load-failure.css`), or a
plain `jini-notice jini-notice-error` box without one.
