import type { DevicePreviewDevice } from "./DevicePreview/DevicePreview.hooks.js";
import { LINE_ICON } from "./line-icon.js";

// Keep all three outlines on the same grid and stroke so the icon-only control reads as one set.
const DEVICE_GEOMETRY = {
  desktop: { rect: { x: "3", y: "4", width: "18", height: "12", rx: "1.5" }, path: "M2 19h20" },
  tablet: { rect: { x: "4", y: "3", width: "16", height: "18", rx: "2" }, path: "M11 18h2" },
  mobile: { rect: { x: "7", y: "2", width: "10", height: "20", rx: "2" }, path: "M11 18h2" },
} as const;

/** Decorative glyph; the toggle supplies the translated accessible name. */
export function DevicePreviewIcon({ device }: { device: DevicePreviewDevice }) {
  const geometry = DEVICE_GEOMETRY[device];
  return (
    <svg {...LINE_ICON} width={16} height={16} focusable={false}>
      <rect {...geometry.rect} />
      <path d={geometry.path} />
    </svg>
  );
}
