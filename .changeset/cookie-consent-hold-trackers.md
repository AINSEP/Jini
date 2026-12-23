---
'@jini-ai/cookie-consent': minor
'@jini-ai/core': minor
---

Known trackers are held until consent, even when nobody declared them. A declared script for a listed host now gains that host's category, and with the banner off it stays paused (readiness code `KNOWN_TRACKER_PAUSED`) until `hostChoices` says `keep` (a kept tracker loads without asking, whatever category was declared); `heldWhenConsentOff: false` no longer releases it. The new `holdTrackerTags` helper (`@jini-ai/cookie-consent/site/hold-trackers`) holds pasted tracking tags in page HTML without changing their bytes.
