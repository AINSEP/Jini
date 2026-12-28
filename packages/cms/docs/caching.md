# CMS caching strategy

## Public pages

Apply the page response policy after resolving visitor state and rendering the
page. Use revalidation as the default for anonymous dynamic pages. A host
that enables shared freshness should choose a lifetime within its publication
delay budget and include the effective host, path, locale, and any render-affecting
request variants in the key. Honor every response's cache directives and
`Vary` header. Member, preview, form feedback, and consent-sensitive
responses follow the existing private policy. Live comments are private.

For static exports, deploy versioned files together and switch the active
version as a unit. Cache versioned URLs independently of the active version.
At stable URLs, revalidate on access or purge atomically with the switch.

## Derived data

Scope cache entries by workspace and projection. Include the effective origin
for results containing absolute URLs. Compute permission-dependent reads per
request unless the cache key and its invalidation account for the full
authorization context. Keep database writes authoritative.

Invalidate after commit using the existing outbox. Subscribers should tolerate
duplicate and out-of-order events by evicting entries or advancing a generation.
An in-flight build may populate the cache only while its generation is current.
Expire time-dependent results by their earliest scheduled transition. Use
bounded stores, and let cache misses rebuild from canonical data. Instances
that share traffic need invalidation delivery to each instance or a shared
generation before enabling cross-request caching of mutable projections.

The sitemap service is the existing example. It scopes by workspace, bypasses
its local cache for request-specific origins, and expires or invalidates entries
at publication boundaries.

## Media objects

Use workspace-scoped content keys for blob bytes and versioned keys for
renditions. Include the source content identity, transform version, and served
format when caching derivatives. Keep storage keys private. The media route must
decide access before serving bytes or answering a conditional request. A change
to access eligibility requires invalidation at stable delivery URLs. Use
revalidation where eligibility can change independently of the bytes.

Track cache hits, rebuild failures, invalidation lag, and memory use by cache
layer. On cache or invalidation failure, prefer canonical reads for mutable
public content and permission-dependent decisions.
