# Public question and answer content model

Store one record for each editorially owned question. Give it a stable ID across copy edits and URL changes. Render its answer as a visible block at the canonical page URL with a stable fragment when the page contains several answers. Reuse the existing CMS entry and publishing workflow to store and publish the record. Other pages should reference the canonical block.

| Field | Meaning |
| --- | --- |
| Question | Reader-facing wording for a single intent |
| Answer URL | Absolute public HTTP(S) link to the visible canonical block |
| Answer text | Direct response followed by any qualifications the reader needs |
| Updated at | Timestamp of the last substantive edit |
| Reviewed at | Timestamp of the last editorial review of the answer and its claims |
| Evidence | Source title and URL, the claim it supports, and when an editor last verified it |

Validate records with the accompanying JSON Schema and enable format validation. Check ID uniqueness within the site and ensure each canonical URL identifies one published block. Keep review and verification timestamps truthful. A content edit advances the update timestamp. A completed editorial review advances the review timestamp. Keep evidence links next to the claims they support in the rendered answer. Use structured data only when the page qualifies for that type and the markup reflects its visible content.

## Freshness and scoring

Keep the review interval in site settings. A 90-day default is suitable for general reference content. Flag records for review after the interval or after a substantive edit that postdates the last review. Treat a known broken citation as a separate review trigger. Keep editorial checks independent so they are actionable. Track whether a canonical block is present, claims have evidence where needed, and the review is current.

## Analytics

Use the stable ID to aggregate published answer views and evidence link clicks through the site's existing analytics and consent controls. Use the reporting window and denominators when comparing metrics. Attribute referrals or citations to an external answer engine only when a provider actually supplies that attribution. Keep question text, viewer identifiers and evidence URLs out of analytics event payloads.
