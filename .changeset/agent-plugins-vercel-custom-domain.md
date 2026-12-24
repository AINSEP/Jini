---
"@jini-ai/agent-plugins": patch
---

Publishing to Vercel now writes the site's own custom domain into its canonical link, `og:url` and sitemap, instead of `<project>.vercel.app`. A custom domain is used once it is verified on the project and Vercel reports its DNS as set up; until then, or if that cannot be checked, `<project>.vercel.app` stays.
