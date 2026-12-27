/**
 * @module Icon
 *
 * A minimal inline-SVG icon set covering only the glyphs this package's own
 * components use. Kept private so low-level chat leaves remain small; the
 * higher-level ChatPane composition also reuses `@jini-ai/ui`'s generic
 * AgentIcon and WorkingDirPicker.
 */
import type { ReactNode, SVGProps } from 'react';

export type IconName =
  | 'spinner'
  | 'check'
  | 'close'
  | 'chevron-down'
  | 'chevron-left'
  | 'chevron-right'
  | 'folder'
  | 'file'
  | 'image'
  | 'comment'
  | 'search'
  | 'plus'
  | 'monitor'
  | 'globe'
  | 'pencil'
  | 'copy'
  | 'split'
  | 'external-link'
  | 'retry'
  | 'pin'
  | 'broom'
  | 'expand'
  | 'collapse'
  | 'more'
  | 'arrow-up';

interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName;
  size?: number | string;
}

const CROSS = <><path d="M20 4 4 20" /><path d="m4 4 16 16" /></>;

// Each glyph's SVG children; `Icon` wraps them in the shared `<svg>` shell.
const ICON_GLYPHS: Record<IconName, ReactNode> = {
  spinner: <path d="M21 12a9 9 0 1 1-6.22-8.56" />,
  check: <path d="M20 6 9 17l-5-5" />,
  close: CROSS,
  retry: <><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /></>,
  'chevron-down': <path d="m6 9 6 6 6-6" />,
  /** Conversation-switcher trigger — a speech bubble reads as "chat history" without a label. */
  comment: (
    <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
  ),
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>,
  plus: <><path d="M12 5v14" /><path d="M5 12h14" /></>,
  monitor: <><rect x="3" y="3" width="18" height="13" rx="2" /><path d="M12 16v5M8 21h8" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><ellipse cx="12" cy="12" rx="4" ry="9" /><path d="M3 12h18" /></>,
  'chevron-left': <path d="m15 18-6-6 6-6" />,
  'chevron-right': <path d="m9 18 6-6-6-6" />,
  folder: <path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />,
  file: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" /><path d="M14 2v6h6" /><path d="M8 13h8M8 17h6" /></>,
  image: <><rect width="18" height="18" x="3" y="3" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-5-5L5 21" /></>,
  pencil: <><path d="m16 3 5 5L8 21H3v-5L16 3Z" /><path d="m14 5 5 5" /></>,
  /** Per-message copy affordance (MessageRow.tsx). Two overlapping squares -- the conventional copy glyph. */
  copy: <><rect width="14" height="14" x="8" y="8" rx="2" ry="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" /></>,
  /** Per-message fork affordance (ForkMessageButton.tsx): lucide's `split`, one path dividing in two. */
  split: <><path d="M16 3h5v5" /><path d="M8 3H3v5" /><path d="M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3" /><path d="m15 9 6-6" /></>,
  /** The small "open in new tab" arrow after a link to the owner's own site or admin (MarkdownLink.tsx). */
  'external-link': <><path d="M7 17 17 7" /><path d="M8 7h9v9" /></>,
  /** A conversation row's pin toggle (ConversationList.tsx). Drawn as one closed head so a caller's
   *  `fill="currentColor"` turns the outline (unpinned) into the solid pin (pinned) with no second glyph. */
  pin: <><path d="M12 17v5" /><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" /></>,
  /** The docked chat's size toggle (ChatDockHeader.tsx): arrows to the corners, then back in. */
  expand: <><path d="M15 3h6v6" /><path d="m21 3-7 7" /><path d="M9 21H3v-6" /><path d="m3 21 7-7" /></>,
  collapse: <><path d="M20 10h-6V4" /><path d="m14 10 7-7" /><path d="M4 14h6v6" /><path d="m3 21 7-7" /></>,
  /** A conversation row's actions menu (ConversationRowMenu.tsx): three filled dots, so a thin stroke still shows them. */
  more: <g fill="currentColor"><circle cx="12" cy="5" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="12" cy="19" r="1" /></g>,
  /** A queued message's "Send now" (QueuedUserMessage.tsx). */
  'arrow-up': <><path d="M12 19V5" /><path d="m5 12 7-7 7 7" /></>,
  /** "Clean up chats" in the chat settings (ChatCleanupPanel.tsx): a broom reads as tidying, not deleting. */
  broom: <><path d="m16 22-1-4" /><path d="M19 14a1 1 0 0 0 1-1v-1a2 2 0 0 0-2-2h-3a1 1 0 0 1-1-1V4a2 2 0 0 0-4 0v5a1 1 0 0 1-1 1H6a2 2 0 0 0-2 2v1a1 1 0 0 0 1 1" /><path d="M5 14h14l1.97 6.77A1 1 0 0 1 20 22H4a1 1 0 0 1-.97-1.23z" /><path d="m8 22 1-4" /></>,
};

export function Icon({ name, size = 14, strokeWidth = 1.6, ...rest }: IconProps) {
  // The spinner alone puts its spin class in front of any caller-supplied one.
  const className = name === 'spinner' ? `jini-icon-spin ${rest.className ?? ''}`.trim() : rest.className;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
      {...rest}
      className={className}
    >
      {ICON_GLYPHS[name]}
    </svg>
  );
}
