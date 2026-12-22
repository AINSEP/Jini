# app-identity (admin screen)

Settings screen for the app's name, icon and web address.

The host passes an `AppIdentityPort` (`load`, `save`, optional `pickIcon` for choosing or uploading
an icon) and binds it:

```tsx
<AppIdentity useAppIdentityHook={() => useAppIdentity({ port }, { t })} />
```

The port is read once on mount. The screen does not change the running app's window title, icon or
address; applying the saved values is the host's job. Styling uses the same `jini-*` classes as the
workspace screen, plus `jini-app-identity-page` and `jini-app-identity-icon`.
