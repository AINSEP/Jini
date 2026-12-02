# Admin extraction provenance

| Sheet | Destination | Source |
| --- | --- | --- |
| 107 | `src/security/react/live/Security.tsx` | Tovu `724ddc31a`, `apps/admin/src/features/security/Security.tsx:101–196` |
| 113 | `src/shell/lib/execution-settings-ledger.ts` | Tovu `724ddc31a`, `apps/admin/src/lib/execution-settings.ts:80–112,216–251,264–532`; host defaults and runtime binding retained |
| 115 | `src/react/settings/SettingsPageLayout.tsx` | Tovu `724ddc31a`, generic layout/tab/locale/About portions of `apps/admin/src/features/settings/SettingsUi.tsx:143–754`; tab bodies and host composition retained |

The existing Admin module-kit `SecurityPage` and Access Tokens UI remain available this wave. Sheet 107 adds the live slot-only shell with host-bound owner controls and domain panels. The owner requires a separate follow-up to retire the module-kit Access Tokens variant after the richer Integrations view is adopted.

## Posts list host-wrapper retirement (adm-posts)

The reusable Posts screen and controller were already present at
`src/posts/Posts.tsx` (`bindPosts`, `Posts`, `postsListNotice`) and
`src/posts/hooks/use-posts.hooks.ts` (`bindPostsHooks`, `usePosts`, `usePostRowMenuHandleMap`).
This pass reuses those implementations and their existing browser exports instead of duplicating them.
The host deletes `apps/admin/src/features/posts/Posts.tsx` and
`apps/admin/src/features/posts/hooks/use-posts.hooks.ts`; only composition remains in its
feature entry point and existing host dependency module.

Four portable notice cases move from the host's `Posts.unit.test.tsx` into
`src/posts/__tests__/posts-list-notice.unit.test.tsx`. Two direct row-handle hook cases move
from the host's `use-posts.unit.test.ts` into
`src/posts/__tests__/post-row-menu-handle-map.unit.test.ts`, with handle policy supplied
through the existing injection seam. Host route, locale, transport/ApiError, and full-kit
integration cases remain with the host. No new runtime entry or production export is introduced.
The two reused subpaths gain missing exact `typesVersions` mappings to match their existing exports.
