---
'@jini-ai/ui': patch
---

`ExecutionTab` loads its model list by itself again for a host that does not pass `credentialRead`. Waiting for the initial credential read and for a required key now happens only when that prop is forwarded, and `useExecutionCredential`'s `canDiscoverModels` is once more `false` only for a stored key that belongs to another endpoint.
