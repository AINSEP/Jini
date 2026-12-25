---
"@jini-ai/agent-plugins": patch
---

Publishing to Vercel now writes the site's own custom domain into its canonical link, `og:url` and sitemap, instead of `<project>.vercel.app`. A custom domain is used once it is verified on the project and Vercel reports its DNS as set up. A check that Vercel cannot answer (a rate limit, an outage, a timeout) is retried once after a short wait; if it still fails, or the DNS is not set up yet, `<project>.vercel.app` stays and the publish result says which domain was passed over and why, so publishing again can switch it.
