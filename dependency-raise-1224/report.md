# Dependency raise 1224

**In progress**

Fix branch: `fix/dependency-advisories-1224`, from main at 7bb63f7c.

| Commit | Chain |
| --- | --- |
| f571c292 | domutils below 4.1.0 |
| a57a930e | image-size 1.x under pptxgenjs |
| 6e9bb027 | parse5 7 under jsdom 25 and 26 |

- hono stays at 4.13.23. 4.13.26 was published 2026-12-12 13:21 UTC, so the 14-day rule allows it from 2026-12-26 13:21 UTC.
- plist and http-cache-semantics are not in the lockfile.
- Build, typecheck, guard, ratchets, consumer proof and output comparison are done and pass. The remaining test suites are still running.
