import type { ComponentType } from "react";

/** Shared connection state glyphs keep source control independent of deployment UI. */
/**
 * The checkmark inside a completed step's marker (`StaticSiteTab.tsx`'s `CredentialStepDone`) — the
 * same check-glyph path {@link CapabilityMark} uses for "Supported", reused here rather than
 * redrawn, so the two ✓ marks on this tab (a capability that survives the export, a credential
 * that's connected) read as the same symbol meaning the same thing. Always `aria-hidden`: the
 * summary text next to it already states "connected" in words — this glyph is reinforcement on a
 * step marker that already has its own accessible summary, not the only place the fact lives (a
 * genuine second appearance, not this icon file's usual "every icon sits next to text that already
 * says the same thing" rule stretched to cover something new).
 */
export function StepDoneIcon({ size = 12, lineIcon, Icon }: { size?: number; lineIcon: { viewBox: string; fill: string; stroke: string; strokeWidth: number; strokeLinecap: "round"; strokeLinejoin: "round"; "aria-hidden": true }; Icon: ComponentType<{ name: "check-long" | "chevron-down"; size: number; focusable: undefined; viewBox: string; fill: string; stroke: string; strokeWidth: number; strokeLinecap: "round"; strokeLinejoin: "round"; "aria-hidden": true | "true" }> }, _optional: Record<string, never> = {}) {
  return (
    <Icon name="check-long" size={size} focusable={undefined} {...lineIcon} stroke="currentColor" strokeWidth={2.5} aria-hidden="true" />
  );
}

/**
 * The disclosure chevron on a collapsed `<summary>` (`StaticSiteTab.tsx`'s `CredentialStepDone`),
 * rotated 180° by CSS when its `<details>` is open.
 *
 * Exists because that summary had NO expand affordance at all (owner-reported, 2026-08-15): the row
 * was clickable and its stylesheet had deliberately stripped the browser's native triangle
 * (`list-style: none` plus the `::-webkit-details-marker` reset), on the reasoning that "the row's
 * own hover/focus are signifier enough". They are not — a reader with a rotated access token had no
 * way to discover the row could be opened to replace it. This is that missing signifier, restored
 * on purpose rather than by putting the native triangle back: the stripped triangle would sit at
 * the START of the row, competing with the step marker for "which glyph means what", which is the
 * problem the reset was avoiding. This one sits at the END, beside a visible text label that says
 * what opening does.
 *
 * `aria-hidden` like every other icon here, and for the usual reason: `<summary>` already exposes
 * its own expanded/collapsed state to a screen reader, and the label beside this glyph already says
 * the rest in words.
 */
export function DisclosureChevron({ size = 14, lineIcon, Icon }: { size?: number; lineIcon: { viewBox: string; fill: string; stroke: string; strokeWidth: number; strokeLinecap: "round"; strokeLinejoin: "round"; "aria-hidden": true }; Icon: ComponentType<{ name: "check-long" | "chevron-down"; size: number; focusable: undefined; viewBox: string; fill: string; stroke: string; strokeWidth: number; strokeLinecap: "round"; strokeLinejoin: "round"; "aria-hidden": true | "true" }> }, _optional: Record<string, never> = {}) {
  return (
    <Icon name="chevron-down" size={size} focusable={undefined} {...lineIcon} />
  );
}

