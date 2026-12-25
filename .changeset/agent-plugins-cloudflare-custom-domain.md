---
"@jini-ai/agent-plugins": patch
---

Publishing to Cloudflare Workers or Pages now writes the site's own custom domain into its canonical link, `og:url` and sitemap, instead of `<project>.pages.dev` or `<project>.<account>.workers.dev`. A custom domain is used once it is attached to the project or Worker and Cloudflare reports it live (a Pages domain that is active; a Worker domain bound to this Worker with an active certificate), including on later publishes that do not name it. A check that Cloudflare cannot answer (a rate limit, an outage, a timeout) is retried once after a short wait; if it still fails, the token cannot read the project, or the domain is not live yet, the platform address stays and the publish result says which domain was passed over and why, so publishing again can switch it. If the token cannot read a Worker domain's certificate, the note says which permission to add.
