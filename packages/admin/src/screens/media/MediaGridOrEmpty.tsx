import { distinctRowNames } from "../../core/data-table/distinct-row-names.js";
import type { AdminMedia } from "@jini-ai/core/contracts/site/cms-admin-media";
import type { MediaGridSize } from "./grid-size.js";
import type { useMediaCardDetails } from "./hooks/use-media-card-details.hooks.js";
import type { useMediaCardMetadata } from "./hooks/use-media-card-metadata.hooks.js";
import type { MediaContentTabId } from "./hooks/use-media-tabs.hooks.js";
import type { MediaProps } from "./Media.js";
import type { useMediaSelection } from "./hooks/use-media-selection.hooks.js";
import type { MediaController } from "./hooks/use-media.hooks.js";
import { MediaCard } from "./MediaCards.js";

/**
 * The grid-or-empty-state half of the "all"/"images"/"videos" tabs — split out of `Media` for the
 * same reason `MediaToolbar`/`MediaPurgeDialog` above already are: `visibleMedia.length === 0`'s
 * nested tab-kind ternary was one of that component's own independent branches (and, per
 * `sonarjs/no-nested-conditional`, a nested ternary in its own right); scored here in its own scope
 * instead.
 */
export function MediaGridOrEmpty({ useMediaCardDetailsHook, useMediaPreviewHook, useMediaCardMetadataHook, activeTab, visibleMedia, mediaExpandHandles, gridSize, editingId, locale, viewerTimeZone, t, onExpand, onToggleEdit, onTrash, onRestore, rowSavingId, onRequestPurge, selection, kit, deps }: { useMediaCardDetailsHook: typeof useMediaCardDetails; useMediaPreviewHook: MediaProps["hooks"]["useMediaPreviewHook"]; useMediaCardMetadataHook: typeof useMediaCardMetadata; gridSize: MediaGridSize; activeTab: MediaContentTabId; visibleMedia: AdminMedia[]; mediaExpandHandles: string[]; editingId: string | null; locale: string; viewerTimeZone: string; t: (key: string) => string; onExpand: (index: number) => void; onToggleEdit: (item: AdminMedia) => void; onTrash: (item: AdminMedia) => void; onRestore: (item: AdminMedia) => void; rowSavingId: string | null; selection?: ReturnType<typeof useMediaSelection>; onRequestPurge: (item: AdminMedia | null) => void; } & Pick<MediaProps, "kit" | "deps">, _optional = {}) {
  const { isPhone, openDetails } = useMediaCardDetailsHook({ onToggleEdit });
  if (visibleMedia.length === 0) return <MediaEmptyState tab={activeTab} t={t} />;
  const titleFor = distinctRowNames({ rows: visibleMedia, nameOf: item => item.title });
  const fileNameFor = distinctRowNames({ rows: visibleMedia, nameOf: item => deps.mediaFileName({ title: item.title, contentType: item.contentType }) });

  return (
    <div className="media-grid" data-size={gridSize}>
      {visibleMedia.map((item, index) => (
        <MediaCard kit={kit} deps={deps}
          useMediaPreviewHook={useMediaPreviewHook}
          useMediaCardMetadataHook={useMediaCardMetadataHook}
          key={item.id}
          item={item}
          accessibleTitle={titleFor(item)}
          accessibleFileName={fileNameFor(item)}
          {...(selection && item.status === "active" ? { selection: { checked: selection.selected.has(item.id), pending: selection.pending, toggle: () => selection.toggle(item) } } : {})}
          showTrashCountdown={activeTab === "trash"}
          handle={mediaExpandHandles[index]}
          onExpand={() => onExpand(index)}
          menu={{ editingId, locale, viewerTimeZone, rowSavingId, isPhone, onOpenDetails: openDetails, onToggleEdit, onTrash, onRestore, onRequestPurge }}
          t={t}
        />
      ))}
    </div>
  );
}

/** Every content tab uses the same empty card, with its own translated explanation. */
function MediaEmptyState({ tab, t }: { tab: MediaContentTabId; t: (key: string) => string }, _optional = {}) {
  const messages = {
    all: ["No media uploaded yet.", "Use Upload image above to add your first file."],
    images: ["No images yet.", "Uploaded images appear here once you add them."],
    videos: ["No videos yet.", "Uploaded videos appear here once you add them."],
    trash: ["Trash is empty.", "Media you trash appears here."],
  } as const;
  const [heading, description] = messages[tab];
  return (
    <div className="card">
      <div className="empty-state">
        <p>{t(heading)}</p>
        <p className="page-description">{t(description)}</p>
      </div>
    </div>
  );
}

/** Non-error status for an upload that was stored as-is because its web-playable copy could not be made.
 *  The server sends only the fixed code; the sentence is localized here. */
export function UploadConversionStatus({ notice, t, deps }: { notice: MediaController["conversionNotice"]; t: (key: string) => string } & Pick<MediaProps, "deps">, _optional = {}) {
  const { VIDEO_CONVERSION_NOTICE_KEY } = deps;
  if (notice !== "web-copy-unavailable") return null;
  return <div role="status" className="notice">{t(VIDEO_CONVERSION_NOTICE_KEY)}</div>;
}

/** Note shown on a filtered tab when some assets have no detected type. See `rules.ts`'s
 *  `hasUntypedMedia` for why this is normally absent, and why silence would be the wrong default. */
export function UntypedMediaNote({ t }: { t: (key: string) => string }, _optional = {}) {
  return (
    <div className="notice">
      {t("Some items have no detected type and aren't shown in this tab.")}{" "}
      {t("You can find them on the All tab.")}
    </div>
  );
}
