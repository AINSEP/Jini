---
'@jini-ai/http-kit': patch
---

A route whose credential is `mcp-bearer` is no longer admitted by the launcher header alone; the normal bearer check applies.

A throwing `admitOpaqueAsset`, `credentialForRequest` or `isUpload` callback now refuses the request with HTTP 500 and the new `CALLBACK_FAILED` code instead of escaping the listener.

A throwing `onLauncherRequest` callback is now logged and the admitted request continues.

`admitOpaqueAsset` now also receives `fetchSite`.

A replacement path from `admitOpaqueAsset` that contains dot segments, plain or encoded, is no longer used.
