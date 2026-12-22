---
"@jini-ai/http-kit": patch
"@jini-ai/ui": patch
---

Add `build-identity` entry points so a host can warn a person whose open tab runs older code than the server: an uncached route in `@jini-ai/http-kit/build-identity`, and `StaleBuildNotice` / `useBuildIdentity` in `@jini-ai/ui/build-identity`.
