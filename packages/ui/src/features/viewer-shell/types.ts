/** One entry in a viewport-preset list (desktop/tablet/mobile, or any other
 *  host-defined breakpoint set). `width`/`height` of `null` means "no fixed
 *  frame" (typically the first/default preset). */
export interface ViewportPreset {
  id: string;
  label: string;
  /** Longer text for `title`/`aria-label`; falls back to `label`. */
  title?: string | undefined;
  /** Icon name passed straight to the host's icon renderer (e.g. a
   *  `RemixIcon` name). Optional — a preset with no icon just shows text. */
  icon?: string | undefined;
  width: number | null;
  height: number | null;
}

/** One option in a `SegmentedToggle`. */
export interface SegmentedOption<TValue extends string = string> {
  value: TValue;
  label: string;
  title?: string | undefined;
  icon?: string | undefined;
}
