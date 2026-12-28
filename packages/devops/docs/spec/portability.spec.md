# Import and export contracts

Choose the artifact by its intended operation.

| Artifact | Receiver | Compatibility boundary |
| --- | --- | --- |
| Version 2 share archive | Verified site import | Archive version and a schema identity recognized by the receiver |
| Static export | Static file server | Rendered HTML and assets, with backend-dependent behavior omitted |
| Publish-content bundle | Authorized content update | Portable copy identity, destination access and a content baseline |
| Repository backup | Backup tooling | Repository backup manifest and its configured restore procedure |

The share archive is the restore interchange format. Producers should use the
shared archive codec and inventory helpers. The manifest identifies the format,
profile, source schema, scoped data, and the size and digest of each restore file.
Optional static copies can be consumed independently of the restore. Optional
sealed keys use the dedicated saved-keys port and require recipient authorization.

An importer should stage the archive in private storage, apply byte and entry
limits, reject duplicate or aliasing paths, validate the manifest against the
trusted migration journal, and verify the sealed inventory before making the
restore available. Digest checks establish consistency with the supplied manifest.
Trust in the producer and permission to restore come from the host's authenticated
workflow.

Create-new restore uses a destination allocated by the host. Updating an existing
copy uses verified content and media projected into a publish-content bundle.
Bind the plan to the authorized destination, surface conflicts to the operator,
and require confirmation before execution. Preserve the verified archive for a
bounded retry period. Treat provider bindings as destination-specific and let the
operator reconnect them there.

A format change needs a receiver compatibility rule before producers emit it.
Exercise the shared codec with producer-to-receiver fixtures for same-version
restore, a recognized older schema, unsupported format, inventory mismatch and
same-copy update conflicts. Cross-product interchange for additional entity types
needs explicit field mappings and representative fixtures from both endpoints.
