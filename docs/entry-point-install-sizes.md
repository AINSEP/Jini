# Smaller installs for individual entry points

Keep the five published packages and their dependencies unchanged. Package managers install dependencies per package. A new export inside the same package would still install the whole set.

## Measured third-party bytes

These are regular-file bytes from the Linux pnpm 10.33.2 install. Follow each manifest's production dependencies recursively, including those reached through workspace packages. Count each resolved package directory once per column and row. Exclude workspace code, nested dependency directories when sizing a package, symlinks, peers, optional dependencies and development tools. The core dependency tree contributes 12,880 bytes from stemmer. The protocol dependency tree contributes 6,148,944 bytes from Zod.

| Current import under @jini-ai | Proposed opt-in package under @jini-ai | Current | Retained | Avoidable |
| --- | --- | ---: | ---: | ---: |
| devops/backup/plan-store | backup-plan-store | 1,413,732 | 0 | 1,413,732 |
| office/storage | office-storage | 6,161,824 | 12,880 | 6,148,944 |
| ui/visible-interval | visible-interval | 11,218,519 | 0 | 11,218,519 |
| platform/fetch-with-timeout | fetch-with-timeout | 4,974,769 | 12,880 | 4,961,889 |
| cms/asset-transfer/copy-tool | asset-copy-tool | 3,301,332 | 12,880 | 3,288,452 |

Retained bytes model the dependencies required by emitted JavaScript and declarations. Office storage keeps core for settings types. Platform and CMS keep core at runtime. The plan store uses Node built-ins. The interval utility is standalone. These are isolated installs. Another dependency in an application may already require the same files, so the rows cannot be added to predict application savings.

## Feature ownership

- **Devops** keeps YAML with workflow editing (685,953 bytes) and parse5 with HTML export and backup inspection (714,899).
- **Office** keeps Zod with document, spreadsheet, slide, note and export validation (6,148,944). Leave editor, PDF and spreadsheet peers optional.
- **UI** keeps protocol with event consumers (6,148,944), parse5 with HTML tools (714,899), micromark and its GFM extension with Markdown (1,312,908), and the five Radix packages, class-variance-authority, clsx and tailwind-merge with controls (3,028,888). React peers stay with the existing UI package.
- **Platform** keeps undici with cache and multipart adapters (1,693,130). HTML and mail use parse5 (714,899). The complete HTML-to-Markdown group including parse5, both hast utilities and both mdast utilities costs 3,268,759.
- **CMS** keeps noble hashes with theme hashing (691,646), slugify with slug generation (66,125), parse5 with HTML handling (714,899), DOMPurify with SVG handling (1,641,942) and the JSON schema validator with post and image operations (173,840).

## Compatible rollout

1. Extract each listed entry and its local support modules into the proposed package. Keep relative modules private. Preserve runtime boundaries and declaration identities. Do not import the original package from the extracted package.
2. Publish the small packages first. In a later release, re-export from the existing entry points and retain the current dependency and peer guarantees. Keep existing root barrels, side effects and styling intact.
3. Check clean installs of packed artifacts with the old imports and the new imports independently. Verify runtime loading, declaration resolution, dependency trees and measured bytes. Migrate consumers only when they choose the smaller import.
