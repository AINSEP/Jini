import type { ReactNode } from "react";
import { useMediaFileDrop } from "./hooks/use-media-file-drop.hooks.js";
import type { MediaController } from "./hooks/use-media.hooks.js";

/** The library panel as a drop target. Styles are inline so the drop state shows with any host
 *  stylesheet; the Upload button stays the keyboard route. */
export function MediaDropZone({ takeFiles, t, children, useMediaFileDropHook = useMediaFileDrop }: Pick<MediaController, "takeFiles" | "t"> & { children: ReactNode; useMediaFileDropHook?: typeof useMediaFileDrop }, _optional = {}) {
  const { dragging, dropHandlers } = useMediaFileDropHook({ takeFiles });
  return (
    <div className="media-drop-zone" data-dragging={dragging || undefined} {...dropHandlers}
      style={{ position: "relative", display: "flex", flexDirection: "column", gap: "inherit",
        outline: dragging ? "2px dashed currentColor" : undefined, outlineOffset: 4 }}>
      {dragging ? (
        <div role="status" className="media-drop-hint"
          style={{ position: "absolute", top: 8, left: "50%", transform: "translateX(-50%)", zIndex: 1, pointerEvents: "none",
            padding: "8px 16px", border: "1px solid currentColor", borderRadius: 6, background: "Canvas", color: "CanvasText" }}>
          {t("Drop the file to upload")}
        </div>
      ) : null}
      {children}
    </div>
  );
}
