---
"@jini-ai/admin": patch
---

The page editor no longer imports the post-address rule itself. To let a draft page's address follow its title, pass `derivePostSlugBase` and `isAutomaticPostSlug` (from `@jini-ai/cms/posts/slug`) in the page editor dependencies; without them the address stays as stored.
