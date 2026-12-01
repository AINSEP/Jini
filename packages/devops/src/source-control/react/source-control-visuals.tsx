import type { OverviewIcon } from "../../deploy/react/deployment-visuals.js";
/** Source Control's connection icon and shared decorative check/disclosure glyphs.
 * Provider names remain text. Every glyph accompanies a visible label and stays aria-hidden. */

// Line-icon attributes: components/line-icon.ts.


/** The card header's own icon — two nodes joined by a line, the generic shape of "a connection,"
 *  not any one host's mark. Distinct from `deployment-visuals.tsx`'s `StaticSiteIcon`/`FullSiteIcon`
 *  (a document, a server rack) — this page connects an ACCOUNT, not a deploy target. */
export function SourceControlIcon({ size = 20, lineIcon }: { size?: number; lineIcon: Parameters<typeof OverviewIcon>[0]["lineIcon"] }) {
  return (
    <svg {...lineIcon} width={size} height={size}>
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="18" cy="18" r="2.5" />
      <path d="M8 7.5 16 16.5" />
    </svg>
  );
}

// Both screens pair these decorative glyphs with visible connected/replacement text.
// Keep the named exports so host visual injection and disclosure CSS retain the same contract.
export {
  StepDoneIcon as ConnectedMarkIcon,
  DisclosureChevron as DisclosureChevronIcon,
} from "../../deploy/react/deployment-visuals.js";
