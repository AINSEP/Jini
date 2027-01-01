import { DATA_TABLE_STYLES } from '@jini-ai/core/text';

export const CHAT_PANE_STYLES = `
.jini-chat-pane {
  --jini-chat-bg: #faf9f7;
  --jini-chat-panel: #fdfcfa;
  --jini-chat-text: #1a1916;
  --jini-chat-text-strong: #0d0c0a;
  --jini-chat-muted: #6e6b65;
  --jini-chat-faint: #8a877f;
  --jini-chat-border: #e1e5eb;
  --jini-chat-border-strong: #c9d0da;
  --jini-chat-border-soft: #edf0f4;
  --jini-chat-subtle: #f4f5f7;
  --jini-chat-accent: #c96442;
  --jini-chat-accent-soft: #fbeee5;
  --jini-chat-danger: #c9363b;
  --jini-chat-radius: 8px;
  --jini-chat-radius-lg: 12px;
  --bg-panel: var(--jini-chat-panel);
  --bg-subtle: var(--jini-chat-subtle);
  --border: var(--jini-chat-border);
  --border-strong: var(--jini-chat-border-strong);
  --text: var(--jini-chat-text);
  --text-strong: var(--jini-chat-text-strong);
  --text-muted: var(--jini-chat-muted);
  --danger: var(--jini-chat-danger);
  --radius: var(--jini-chat-radius);
  --radius-lg: var(--jini-chat-radius-lg);
  position: relative;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  min-height: 0;
  height: 100%;
  /* clip after the hidden fallback: a hidden box still scrolls programmatically (a focus() or
     scrollIntoView() inside it), which shifts the pinned composer up and leaves blank pane below. */
  overflow: hidden;
  overflow: clip;
  color: var(--jini-chat-text);
  background: var(--jini-chat-bg);
  font-family: var(--jini-chat-font-body, -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", "Noto Sans", Roboto, "Helvetica Neue", Arial, sans-serif);
  font-size: 13.5px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}
.jini-chat-pane button,
.jini-runtime-popover button,
.jini-runtime-popover select {
  font: inherit;
}
.jini-chat-pane__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 74px;
  padding: 18px 22px 14px;
  border-bottom: 1px solid var(--jini-chat-border-soft);
}
.jini-chat-pane__heading { flex: 1; min-width: 0; }
.jini-chat-dock-header { display: flex; align-items: center; gap: 4px; min-width: 0; padding: 8px 12px; border-bottom: 1px solid var(--jini-chat-border-soft); }
.jini-chat-dock-header__title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 650; }
.jini-chat-dock-header__button { display: grid; flex: none; place-items: center; width: 28px; height: 28px; padding: 0; color: var(--jini-chat-muted); background: transparent; border: 0; border-radius: var(--jini-chat-radius); cursor: pointer; }
.jini-chat-dock-header__button:hover { color: var(--jini-chat-text-strong); background: var(--jini-chat-subtle); }
.jini-chat-dock-header__button:focus-visible { outline: 2px solid var(--jini-chat-accent); outline-offset: 1px; }
.jini-chat-pane__eyebrow {
  display: block;
  margin-bottom: 4px;
  color: var(--jini-chat-muted);
  font-family: var(--jini-chat-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 10px;
  letter-spacing: .1em;
  text-transform: uppercase;
}
.jini-chat-pane__title {
  overflow: hidden;
  margin: 0;
  font-size: 21px;
  font-weight: 650;
  letter-spacing: -.025em;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.jini-chat-pane__new-thread {
  flex: none;
  white-space: nowrap;
  padding: 8px 12px;
  color: var(--jini-chat-muted);
  background: var(--jini-chat-panel);
  border: 1px solid var(--jini-chat-border);
  border-radius: 8px;
  cursor: pointer;
}
.jini-chat-pane__body {
  position: relative;
  min-height: 0;
  overflow: hidden;
  overflow: clip;
}
/* The strip is an extra row. In the three-track grid it took the flexible one and pushed the body
   over it, so a pane that shows it stacks as a column instead. */
.jini-chat-pane:where(:has(> .jini-chat-plugin-usage)) { display: flex; flex-direction: column; }
.jini-chat-pane > .jini-chat-pane__body { flex: 1 1 0; }
.jini-chat-plugin-usage {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  font-size: 12px;
  color: var(--jini-chat-muted);
  background: var(--jini-chat-panel);
  border-bottom: 1px solid var(--jini-chat-border-soft);
}
.jini-chat-plugin-usage__chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  color: var(--jini-chat-text);
  background: var(--jini-chat-subtle);
  border: 1px solid var(--jini-chat-border);
  border-radius: 12px;
}
.jini-chat-plugin-usage button { background: none; border: 0; color: inherit; cursor: pointer; padding: 0 2px; font-size: 16px; }
.jini-chat-pane .jini-message-list {
  height: 100%;
  overflow-y: auto;
  /*
   * .jini-chat-pane__controls is an absolutely-positioned overlay (not a flex/grid sibling that
   * pushes this list up), so its real height has to be reserved here instead. This used to be a
   * flat 240px guess -- and had already gone stale once before that: it started at 170px, a live
   * render outgrew it (composer + footer + working-directory row alone measured 179.75px, clipping
   * the last message's tail under the overlay), and 240px was chosen as a margin above THAT
   * measurement, not a value anything keeps in sync. useChatPaneControlsHeight now measures the
   * overlay's real height live via ResizeObserver and publishes it as
   * --jini-chat-controls-height on the pane root, so this reservation tracks the composer's
   * actual content (an attachment tray, a wrapped multi-line draft, a taller runtime-picker
   * popover) instead of a number that is only ever correct until the next thing that grows it.
   * 240px survives as the fallback for the rare environment without ResizeObserver (SSR; a test
   * harness that never polyfills it) -- everywhere else, the calc() wins.
   */
  padding: 20px 22px calc(var(--jini-chat-controls-height, 240px) + 24px);
  scrollbar-width: thin;
}
/*
 * The floating jump button sits 8px above the composer and is 40px tall, so it reaches past the
 * reservation above. A queued message at the end has Send now and Remove under that corner: reserve
 * the button's whole footprint while one is there.
 */
.jini-chat-pane__body .jini-message-list:has(> .jini-message-user--queued) {
  padding-bottom: calc(var(--jini-chat-controls-height, 240px) + 56px);
}
/*
 * 'Jump to latest' / 'Jump to top' (MessageList.tsx's JumpArrow): a zero-height last child of the
 * scroll container, so it floats without a wrapper element changing the pane's flex layout.
 * Right-aligned, not centred: the centred pill covered the message being read (owner 2026-11-13).
 * Standalone (a host rendering <MessageList> on its own) it is sticky at the list's bottom-right.
 */
.jini-message-list__jump {
  position: sticky;
  bottom: 8px;
  height: 0;
  display: flex;
  justify-content: flex-end;
  align-items: flex-end;
  z-index: 2;
  pointer-events: none;
}
/*
 * Inside the pane it is pinned to .jini-chat-pane__body (position: relative; the list itself is
 * unpositioned, so absolute escapes its scroll and overflow clip) just above the composer overlay.
 * Not sticky: Chrome measures sticky offsets from the list's CONTENT box, i.e. above its
 * composer-sized bottom padding, so 'bottom: controls + 8px' counted that height twice and floated
 * the button ~280px up, mid-transcript on a phone (owner report 2026-11-13). right: 22px matches the
 * list's side padding. z-index 5 beats the controls overlay's 4.
 */
.jini-chat-pane__body .jini-message-list__jump {
  position: absolute;
  left: auto;
  right: 22px;
  bottom: calc(var(--jini-chat-controls-height, 240px) + 8px);
  z-index: 5;
}
.jini-message-list__jump-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 40px;
  height: 40px;
  padding: 0;
  border: 1px solid var(--jini-chat-border);
  border-radius: 50%;
  background: var(--jini-chat-panel);
  color: var(--jini-chat-muted);
  box-shadow: var(--jini-chat-popover-shadow);
  cursor: pointer;
  pointer-events: auto;
}
.jini-message-list__jump-btn:hover { color: var(--jini-chat-text-strong); }
.jini-message-list__jump-btn:focus-visible { outline: 2px solid var(--jini-chat-accent); outline-offset: 2px; }

/* Keep separation local to assistant Markdown and rendered extension cards. */
.jini-message-assistant .jini-message-content {
  display: flex;
  flex-direction: column;
  gap: var(--jini-chat-message-block-gap, 0.75rem);
}

.jini-message-assistant .jini-message-content > * {
  margin-block: 0;
}

.jini-message-assistant > * + .jini-message-ext-events,
.jini-message-assistant > * + .jini-message-extension,
.jini-message-assistant > .jini-message-extension + *,
.jini-message-assistant > * + :is(.jini-message-tools, .jini-tool-group),
.jini-message-assistant > :is(.jini-message-tools, .jini-tool-group) + *,
.jini-message-ext-events > .jini-message-extension + .jini-message-extension {
  margin-block-start: var(--jini-chat-extension-card-gap, 0.75rem);
}

.jini-chat-pane .jini-message {
  margin-bottom: 20px;
  color: var(--jini-chat-text);
  font-size: 14px;
  line-height: 1.62;
}
/*
 * Off-screen rows skip style, layout and paint. Owner report 2026-10-11: typing in a long chat
 * lagged. React was not the cost (no row re-renders per key); the browser was. A keystroke's DOM
 * change can invalidate style for the whole document (a host dock's :has() rule did),
 * and a transcript with ~2,000 tool cards and 3.5 MB of tool output then cost ~50 ms of style
 * recalc per key. With this, only the rows on screen are recalculated (~8 ms). The DOM stays
 * whole: find-in-page, textContent readers and screen readers still see every row.
 * 'auto' in contain-intrinsic-size keeps a row's last real height once it has rendered; the
 * auto-scroll ResizeObserver re-sticks to the bottom as estimated rows resolve.
 * Containment clips paint at the row's edge, so overflow-clip-margin leaves room for focus rings
 * (2px outline + 2px offset); @supports keeps browsers without it on the old, unclipped path.
 */
@supports (overflow-clip-margin: 8px) {
  .jini-chat-pane .jini-message {
    content-visibility: auto;
    contain-intrinsic-size: auto 160px;
    overflow-clip-margin: 8px;
  }
}
/* A mid-run user bubble is nested inside an assistant turn, so the preceding tool/text block
 * has no message-row bottom margin. Give it the same separation as an ordinary next turn. */
.jini-chat-pane .jini-message-user--mid-run {
  margin-top: 20px;
}
/*
 * Bubble on the content, not the row: MessageRow.tsx renders attachments as siblings of
 * .jini-message-content inside .jini-message-user, each with their own chip styling -- bubbling
 * the whole row would nest one background box inside another. This replaces a dead rule this file
 * shipped with (.jini-message-row[data-role="user"] / .jini-message-row.user): MessageRow.tsx
 * has never rendered a jini-message-row class or a data-role attribute, and a user message's
 * root class is jini-message-user, not bare "user" -- the selector never matched anything real.
 */
.jini-chat-pane .jini-message-user .jini-message-content {
  margin-left: auto;
  padding: 10px 13px;
  width: fit-content;
  max-width: 88%;
  /* MOVE: Answers may contain long labels or pasted URLs; wrap them within narrow chat panes. */
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  /* User bubbles share this style at every nesting depth, regardless of message length. */
  background: var(--jini-chat-user-bubble, var(--jini-chat-text));
  color: var(--jini-chat-user-bubble-ink, var(--jini-chat-user-bubble-contrast, var(--jini-chat-bg)));
  border-radius: 12px 12px 3px 12px;
}
/* A host that supplies only the fill still needs readable ink. With no fill override this
   custom property is invalid, so the built-in inverse palette still follows the pane theme. */
@supports (color: contrast-color(black)) {
  .jini-chat-pane .jini-message-user .jini-message-content {
    --jini-chat-user-bubble-contrast: contrast-color(var(--jini-chat-user-bubble));
  }
}
.jini-chat-pane .jini-message-user .jini-message-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: flex-end;
  margin-bottom: 4px;
}
.jini-chat-pane .jini-message-user .jini-message-attachment-chip {
  font: inherit;
  font-size: 11px;
  line-height: 1.4;
  color: var(--jini-chat-muted);
  background: var(--jini-chat-subtle);
  border: 1px solid var(--jini-chat-border);
  border-radius: 999px;
  padding: 3px 10px;
  cursor: pointer;
}
.jini-chat-pane .jini-message-user .jini-message-attachment-chip:hover {
  color: var(--jini-chat-text);
  border-color: var(--jini-chat-border-strong);
}
/* A sent image this browser still holds (SentAttachment.tsx): a small square thumbnail instead of
 * the filename pill. Same click target and preview modal; cover-cropped so mixed aspect ratios line up. */
.jini-chat-pane .jini-message-user .jini-message-attachment-chip.is-thumbnail {
  width: 64px;
  height: 64px;
  padding: 0;
  overflow: hidden;
  border-radius: 10px;
}
.jini-chat-pane .jini-message-user .jini-message-attachment-chip.is-thumbnail:focus-visible {
  outline: 2px solid var(--jini-chat-accent);
  outline-offset: 2px;
}
.jini-chat-pane .jini-message-attachment-thumb {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.jini-chat-pane .jini-message-agent {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: .02em;
  text-transform: uppercase;
  color: var(--jini-chat-muted);
  margin-bottom: 4px;
}
.jini-chat-pane .jini-message-error { color: var(--danger); font-size: 13px; }
.jini-chat-pane .jini-message-pending { color: var(--jini-chat-muted); font-size: 13px; font-style: italic; }
/* Local queue entries share the user bubble; their internal tag carries delivery state. */
.jini-chat-pane .jini-message-user--queued {
  margin: 4px 0 0;
}
.jini-chat-pane .jini-message-queue-tag {
  display: block;
  width: fit-content;
  margin-bottom: 6px;
  padding: 1px 5px;
  border: 1px solid currentColor;
  border-radius: 4px;
  font-size: 11px;
  line-height: 1.4;
  white-space: normal;
  opacity: .75;
}
.jini-chat-pane .jini-message-queue-actions {
  display: flex;
  justify-content: flex-end;
  gap: 2px;
  margin-top: 4px;
}
/* Reset host button chrome while retaining visible keyboard focus and touch targets. */
.jini-chat-pane .jini-message-queue-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  min-width: 32px;
  padding: 0;
  color: var(--jini-chat-muted);
  background: none;
  border: 0;
  border-radius: 6px;
  /* An outline drawn inside the box: the reset above still beats a host's own border. */
  box-shadow: inset 0 0 0 1px var(--jini-chat-border);
  font-size: 13px;
  line-height: 1;
  font-weight: 400;
  cursor: pointer;
}
.jini-chat-pane .jini-message-queue-action--text {
  padding: 6px 12px;
  font-size: 13px;
}
@media (pointer: coarse) {
  .jini-chat-pane .jini-message-queue-action { min-height: 44px; min-width: 44px; }
}
.jini-chat-pane .jini-message-queue-action:hover:not(:disabled) {
  color: var(--jini-chat-text-strong);
  background: var(--jini-chat-border);
}
.jini-chat-pane .jini-message-queue-action:focus-visible {
  outline: 2px solid var(--jini-chat-accent);
  outline-offset: 2px;
}
.jini-chat-pane .jini-message-queue-action:disabled { opacity: .45; cursor: default; }
/*
 * Keep copy and fork visible for keyboard and touch users. Finished replies already end
 * in a row of controls, so they need less space before the next message.
 */
.jini-chat-pane .jini-message-assistant[data-finished] {
  margin-bottom: var(--jini-space-2, 8px);
}
.jini-chat-pane .jini-message-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-top: var(--jini-space-1, 4px);
}
.jini-chat-pane .jini-message-actions:empty { display: none; }
.jini-chat-pane .jini-message-actions--user { justify-content: flex-end; }
.jini-chat-pane .jini-message-notice { align-self: flex-end; font-size: 12px; color: var(--jini-chat-danger, #e5484d); }
.jini-chat-pane .jini-message-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  color: var(--jini-chat-text);
  background: none;
  border: 0;
  border-radius: 6px;
  cursor: pointer;
}
.jini-chat-pane .jini-message-action-btn:hover { color: var(--jini-chat-text-strong); background: var(--jini-chat-subtle); }
.jini-chat-pane .jini-message-action-btn:focus-visible { outline: 2px solid var(--jini-chat-accent); outline-offset: 1px; }
/* Buttons on a failed turn. Unstyled, they take the host's own button look, usually its filled
   primary one, beside 24px icons. */
.jini-chat-pane :is(.jini-chat-recovery-action, .jini-op-copy-details, .jini-error-notice__copy) {
  display: inline-flex;
  align-items: center;
  height: 24px;
  min-height: 0;
  padding: 0 8px;
  font: inherit;
  font-size: 12px;
  color: var(--jini-chat-text);
  background: none;
  border: 0;
  border-radius: 6px;
  box-shadow: none;
  cursor: pointer;
}
.jini-chat-pane :is(.jini-chat-recovery-action, .jini-op-copy-details, .jini-error-notice__copy):hover { color: var(--jini-chat-text-strong); background: var(--jini-chat-subtle); }
.jini-chat-pane :is(.jini-chat-recovery-action, .jini-op-copy-details, .jini-error-notice__copy):focus-visible { outline: 2px solid var(--jini-chat-accent); outline-offset: 1px; }
.jini-chat-pane .jini-continue-notices { display: flex; flex-wrap: nowrap; align-items: center; gap: 8px; margin-top: 8px; }
.jini-chat-pane .jini-continue-notices > span { min-width: 0; }
.jini-chat-pane .jini-continue-notices > button { flex: none; }
.jini-chat-pane .jini-continue-notices__btn {
  padding: 3px 10px;
  color: var(--jini-chat-text);
  background: var(--jini-chat-subtle);
  border: 1px solid var(--jini-chat-border);
  border-radius: 6px;
  cursor: pointer;
}
.jini-chat-pane .jini-continue-notices__btn:focus-visible { outline: 2px solid var(--jini-chat-accent); outline-offset: 1px; }
/* Visually hidden but present in the DOM (never display:none) so the polite live region beside
   each copy button still gets announced — same clip-rect technique this package already uses for
   its other visually-hidden-but-functional controls. */
.jini-chat-pane .jini-message-copy-status,
.jini-chat-pane .jini-md-code-copy-status {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
}
.jini-chat-pane__controls {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 4;
  padding: 0 16px 14px;
  background: linear-gradient(to bottom, transparent, var(--jini-chat-composer-fade, var(--jini-chat-bg)) 22px);
}
.jini-chat-pane__suggestions {
  display: flex;
  gap: 8px;
  margin: 0 2px 8px;
  overflow-x: auto;
}
.jini-chat-pane__suggestion {
  flex: 0 0 auto;
  max-width: 290px;
  overflow: hidden;
  padding: 7px 11px;
  color: var(--jini-chat-muted);
  background: color-mix(in srgb, var(--jini-chat-panel) 92%, transparent);
  border: 1px solid var(--jini-chat-border);
  border-radius: 999px;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.jini-chat-pane__error {
  margin: 0 2px 8px;
  padding: 8px 10px;
  color: var(--jini-chat-danger);
  background: color-mix(in srgb, var(--jini-chat-danger) 7%, var(--jini-chat-panel));
  border: 1px solid color-mix(in srgb, var(--jini-chat-danger) 30%, var(--jini-chat-panel));
  border-radius: 8px;
  font-size: 12px;
}
.jini-chat-pane__error-details {
  margin-top: 4px;
  font-size: 11px;
  opacity: .85;
  overflow-wrap: anywhere;
  user-select: text;
}
.jini-chat-pane__error-hint { display: block; margin-top: 4px; font-size: 11px; opacity: .85; }
.jini-chat-pane__error-action {
  padding: 0;
  color: inherit;
  background: none;
  border: 0;
  font: inherit;
  font-weight: 650;
  text-decoration: underline;
  cursor: pointer;
}
.jini-chat-pane__error-action:hover { opacity: .82; }
.jini-chat-pane__status {
  margin: 0 2px 8px;
  padding: 8px 10px;
  color: var(--jini-chat-muted);
  background: var(--jini-chat-subtle);
  border: 1px solid var(--jini-chat-border);
  border-radius: 8px;
  font-size: 12px;
}
.jini-chat-pane__status--dismissible {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.jini-chat-pane__status--dismissible > button { flex: none; }
/* Why Send is off (still uploading, no model…). Above the composer with the other notices, not in its
   footer row, where it crowded the folder and model buttons. The spinner is the same icon the
   uploading chip uses. */
.jini-chat-pane__blocker {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 8px;
}
.jini-chat-pane__drop-target {
  position: relative;
  margin: -8px -8px -8px;
  padding: 6px;
  border: 2px dashed transparent;
  border-radius: 16px;
  transition:
    background-color .14s ease,
    border-color .14s ease,
    box-shadow .14s ease;
}
.jini-chat-pane__drop-target.is-dragging-files {
  background: color-mix(in srgb, var(--jini-chat-accent-soft) 72%, transparent);
  border-color: var(--jini-chat-accent);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--jini-chat-accent) 15%, transparent);
}
.jini-chat-pane__drop-target.is-dragging-files .jini-composer {
  background: color-mix(in srgb, var(--jini-chat-accent-soft) 58%, var(--jini-chat-panel));
  border-color: color-mix(in srgb, var(--jini-chat-accent) 68%, var(--jini-chat-border));
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--jini-chat-accent) 10%, transparent);
}
.jini-chat-pane__drop-announcement,
.jini-chat-pane .jini-composer-attach-description {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  clip-path: inset(50%);
}
.jini-chat-pane .jini-composer {
  position: relative;
  overflow: visible;
  padding: 0;
  background: var(--jini-chat-subtle);
  border: 1px solid var(--jini-chat-border);
  border-radius: 12px;
  box-shadow: none;
  transition: border-color .16s ease, box-shadow .16s ease;
}
.jini-chat-pane .jini-composer:focus-within {
  background: var(--jini-chat-panel);
  border-color: color-mix(in srgb, var(--jini-chat-accent) 22%, var(--jini-chat-border-strong));
  box-shadow: 0 1px 2px rgba(26, 25, 22, .06), 0 0 0 1px rgba(201, 100, 66, .06);
}
/*
 * Pinned-context zone: whatever a host pins above the composer input (selected plugins, MCP
 * servers, or anything a future host adds -- see 'leadingAccessories''s own doc in 'slots.ts').
 * 'Composer.tsx' only mounts this element when 'slots.leadingAccessories' is a truthy prop value,
 * but a host that always supplies a TRAY COMPONENT rather than conditionally supplying the prop
 * itself (one that internally renders 'null' when nothing is pinned) still leaves an empty node
 * behind -- ':empty' below is what actually collapses THAT case to zero height and zero seam,
 * mirroring '.jini-attachment-tray:empty' a few rules down, which solves the identical problem for
 * the real file-attachment tray.
 *
 * Collapsed (nothing pinned): zero height, zero padding, invisible (0-width) seam -- no reserved
 * space, matching the owner's "if nil, it doesn't animate" requirement exactly, since there is
 * nothing here to animate.
 *
 * Populated: grows to a single fixed-height row via 'max-height' (not 'height: auto', which can't
 * transition) and gains a hairline seam using the SAME border/token '.jini-composer-footer' below
 * already uses one zone down -- reads as one more zone of the same control, not a new floating
 * box. The transition runs both directions, so removing the last pinned item gets a matching exit,
 * not an instant cut.
 *
 * 'overflow-x: auto' turns this into a single scrollable row instead of the wrap-and-grow a naive
 * flex row would do with six or more items; '> *' keeps any direct host child (a single tray
 * wrapper, a bare row of buttons, anything) from shrinking to fit, so overflow -- not internal
 * wrapping -- is what kicks in once content is wider than the zone.
 *
 * The "more content" cue is a real shadow/vignette, not a plain alpha fade -- an alpha fade toward
 * this zone's own background was tried first and rejected on review: the chip and the zone
 * background are already close in luminance, so fading a chip's OWN pixels toward transparent read
 * as "something is clipped/broken", not "swipe for more", at a glance with no hover. The four-layer
 * 'background' below is the standard scroll-shadow technique instead: a real 'color-mix'-tinted
 * vignette (darkens in a light theme, lightens in a dark one, since it's mixed from the theme's OWN
 * text color rather than a fixed hex) drawn at each edge -- but each 'scroll'-attached shadow layer
 * is covered by a same-edge 'local'-attached solid-to-transparent layer that scrolls WITH the
 * content, so the shadow is only ever visible on the edges that still have more to reveal: at rest
 * (scrolled to the start) the left shadow is hidden and the right one shows; scroll all the way to
 * the true end and the right shadow hides too. Verified live (not just by reading the technique):
 * scrolling this element from 0 to its max scrollLeft measurably fades the right cover's computed
 * background-position across the full track and the shadow disappears exactly at the end.
 */
.jini-chat-pane .jini-composer-leading {
  display: flex;
  align-items: center;
  overflow-x: auto;
  overflow-y: hidden;
  max-height: 0;
  padding: 0 12px;
  border-bottom: 0 solid var(--jini-chat-border-soft);
  opacity: 0;
  scrollbar-width: thin;
  transition:
    max-height .22s cubic-bezier(.3, .1, .25, 1),
    padding .22s cubic-bezier(.3, .1, .25, 1),
    border-bottom-width .22s ease,
    opacity .16s ease;
  background-color: var(--jini-chat-subtle);
  background-repeat: no-repeat;
  background-attachment: local, local, scroll, scroll;
  background-position: 0 0, 100% 0, 0 0, 100% 0;
  background-size: 26px 100%, 26px 100%, 20px 100%, 20px 100%;
  background-image:
    linear-gradient(to right, var(--jini-chat-subtle), transparent),
    linear-gradient(to left, var(--jini-chat-subtle), transparent),
    linear-gradient(to right, color-mix(in srgb, var(--jini-chat-text) 30%, transparent), transparent),
    linear-gradient(to left, color-mix(in srgb, var(--jini-chat-text) 30%, transparent), transparent);
}
.jini-chat-pane .jini-composer-leading:not(:empty) {
  max-height: 64px;
  padding: 10px 12px;
  border-bottom-width: 1px;
  opacity: 1;
}
.jini-chat-pane .jini-composer-leading > * {
  flex: none;
  min-width: max-content;
}
/* A pinned to-do card needs more than the one row above, which cut its list off and kept its text on
   one line. Only while a card is there: chips keep their look, the card takes a full row of its own
   and wraps, and its list scrolls under a head that stays in view. */
.jini-chat-pane .jini-composer-leading:has(.op-todo) {
  --jini-chat-todo-list-max-height: none;
  flex-wrap: wrap;
  align-items: flex-start;
  row-gap: 6px;
  max-height: min(240px, 40dvh);
  overflow-y: auto;
}
.jini-chat-pane .jini-composer-leading > :is(.op-todo, :has(.op-todo)) {
  flex: 1 0 100%;
  min-width: 0;
  overflow-wrap: anywhere;
}
.jini-chat-pane .jini-composer-leading .op-todo .accordion-collapsible.open {
  max-height: min(144px, 24dvh);
}
@media (prefers-reduced-motion: reduce) {
  .jini-chat-pane .jini-composer-leading { transition: none; }
}
.jini-chat-pane .jini-attachment-tray {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 88px;
  overflow-y: auto;
  padding: 8px 10px 0;
  scrollbar-width: thin;
}
.jini-chat-pane .jini-attachment-tray:empty { display: none; }
/* Why: the tray is a flex item of '.jini-composer-attachments' and sized to its content, but each chip
   is capped at half the tray (below). Measured at the tray's own content width, that cap cut a lone
   chip to half its natural width and squeezed the thumbnail, name and remove button together. Growing
   the tray to the row first makes the cap resolve against the real width. */
.jini-chat-pane .jini-composer-attachments > .jini-attachment-tray { flex: 1 1 auto; min-width: 0; }
/*
 * The sanctioned reuse path (see '.jini-composer-leading''s own doc above and 'AttachmentTray''s
 * module doc): a host nesting Jini's own tray/chip classes inside the pinned-context zone to match
 * the real attachment tray's look. Un-does the wrap-and-grow rule directly above -- meant for that
 * tray's OWN use one zone down, where wrapping onto a second line is fine -- so the OUTER zone's
 * single scroll axis is the one that wins here instead. The real file-attachment tray is
 * unaffected: it always renders as this zone's sibling ('Composer.tsx'), never its descendant.
 */
.jini-chat-pane .jini-composer-leading .jini-attachment-tray {
  flex-wrap: nowrap;
  max-height: none;
  overflow: visible;
  padding: 0;
}
/* Half the tray's width, so a sidebar-width pane fits two chips per row and its 88px cap shows two
   rows (four chips) before scrolling; at full width each chip took a row and the third was hidden. */
.jini-chat-pane .jini-attachment-chip {
  display: inline-flex;
  align-items: center;
  box-sizing: border-box;
  min-width: 0;
  max-width: min(calc(50% - 3px), 290px);
  height: 36px;
  padding: 3px 4px 3px 5px;
  color: var(--jini-chat-text);
  background: color-mix(in srgb, var(--jini-chat-panel) 88%, var(--jini-chat-subtle));
  border: 1px solid var(--jini-chat-border);
  border-radius: 9px;
  box-shadow: 0 1px 1px rgba(13, 12, 10, .025);
  animation: jini-chat-chip-in .16s ease both;
}
.jini-chat-pane .jini-composer-leading .jini-attachment-chip { max-width: min(100%, 290px); }
@keyframes jini-chat-chip-in {
  from { opacity: 0; transform: translateY(3px) scale(.94); }
  to { opacity: 1; transform: none; }
}
@media (prefers-reduced-motion: reduce) {
  .jini-chat-pane .jini-attachment-chip { animation: none; }
}
.jini-chat-pane .jini-attachment-chip-body {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 7px;
  /* A button (opens the preview modal), reset to the chip's own look. */
  padding: 0;
  font: inherit;
  color: inherit;
  text-align: left;
  background: none;
  border: 0;
  border-radius: 7px;
  cursor: pointer;
}
.jini-chat-pane .jini-attachment-chip-body:focus-visible {
  outline: 2px solid var(--jini-chat-accent);
  outline-offset: 2px;
}
/* A staged image this browser holds: the thumbnail takes the icon tile's place, same size. */
.jini-chat-pane .jini-attachment-chip-thumb {
  display: block;
  flex: 0 0 auto;
  width: 26px;
  height: 26px;
  object-fit: cover;
  border-radius: 7px;
  background: var(--jini-chat-subtle);
}
.jini-chat-pane .jini-attachment-chip-icon {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 26px;
  height: 26px;
  color: var(--jini-chat-muted);
  background: var(--jini-chat-subtle);
  border-radius: 7px;
}
.jini-chat-pane .jini-attachment-chip-icon.is-image {
  color: var(--jini-chat-accent);
  background: var(--jini-chat-accent-soft);
}
.jini-chat-pane .jini-attachment-chip-copy {
  display: flex;
  min-width: 0;
  flex-direction: column;
  line-height: 1.15;
}
.jini-chat-pane .jini-attachment-chip-name {
  overflow: hidden;
  font-size: 11.5px;
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.jini-chat-pane .jini-attachment-chip-size {
  color: var(--jini-chat-muted);
  font-size: 9.5px;
}
.jini-chat-pane .jini-attachment-remove {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 25px;
  height: 25px;
  margin-left: 4px;
  padding: 0;
  color: var(--jini-chat-muted);
  background: transparent;
  border: 0;
  border-radius: 7px;
  cursor: pointer;
}
.jini-chat-pane .jini-attachment-remove:hover,
.jini-chat-pane .jini-attachment-remove:focus-visible {
  color: var(--jini-chat-text-strong);
  background: var(--jini-chat-subtle);
  outline: none;
}
/* Phones: the 25px "x" gets an invisible 44px tap area; the chip keeps its size. The area ends at the
   chip's bottom edge and grows up into the tray's 8px top padding / row gap, because growing down
   past the last row would make the 88px tray scroll by a few pixels. Rows are 8px apart here, not
   6: at a 42px row pitch the second row's area covered the bottom 2.5px of the first row's, leaving
   the top row a 41.5px target. 8px top padding + two 36px rows + an 8px gap is exactly the 88px cap. */
@media (max-width: 640px), (pointer: coarse) {
  .jini-chat-pane .jini-attachment-tray { row-gap: 8px; }
  .jini-chat-pane .jini-attachment-remove { position: relative; }
  .jini-chat-pane .jini-attachment-remove::before {
    content: '';
    position: absolute;
    bottom: -5.5px;
    left: 50%;
    width: 44px;
    height: 44px;
    transform: translateX(-50%);
  }
}
.jini-chat-pane .jini-composer-input {
  display: block;
  box-sizing: border-box;
  width: 100%;
  min-height: 92px;
  resize: none;
  padding: 12px 14px 8px;
  color: var(--jini-chat-text);
  background: transparent;
  border: 0;
  outline: 0;
  font-family: inherit;
  font-size: 13.5px;
  line-height: 1.6;
}
/* Shared focus-zoom floor: embeds at every width, all panes on small/touch viewports. */
.jini-chat-embed .jini-chat-pane .jini-composer-input { font-size: 16px; }
@media (max-width: 640px), (pointer: coarse) {
  .jini-chat-pane.jini-chat-pane .jini-composer-input { font-size: 16px; }
}
.jini-chat-pane .jini-composer-input::placeholder { color: var(--jini-chat-muted); opacity: 1; }
/* A narrow screen gives the transcript the height: the input starts at one line and grows with what is typed. */
@media (max-width: 640px) {
  .jini-chat-pane .jini-composer-input { min-height: 44px; max-height: 40vh; field-sizing: content; }
}
/* In the default row the leading slot gives way first (below), then the model label
   truncates to keep the controls on one line. Unwrapped with no give-way, a picked-folder chip in the
   leading slot squeezed the model picker until send sat on its label (owner report, 2026-10-29).
   Wrapping the trailing group whole still put picker and send on a second row in a narrow dock
   (owner, 2026-10-30 and again 2026-12-14: one line, tighter gaps), so the row no longer wraps and
   every control between the edges is sized to give way instead. */
.jini-chat-pane .jini-composer-footer {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  min-width: 0;
  /* Content box: one 28px control row, so the bar is 41px tall with its padding and seam. */
  min-height: 28px;
  gap: 2px;
  padding: 6px 6px 6px 8px;
  border-top: 1px solid var(--jini-chat-border-soft);
}
.jini-chat-pane .jini-composer-attachment-picker { display: inline-flex; }
/* Host controls slotted at the start of the footer row, right after the attach/discovery "+"
   trigger above -- see ComposerSlots.footerLeadingAccessory's own doc (slots.ts) for why this
   sits separately from the trailing footer accessories. */
/* Basis 0 with an explicit zero minimum, so the slot gives way instead of forcing the row past the
   dock: a chip in it truncates rather than pushing Send out. It grows back to its content, never
   past it. */
.jini-chat-pane .jini-composer-footer-leading {
  display: inline-flex;
  flex: 1 1 0%;
  align-items: center;
  min-width: 0;
  max-width: max-content;
}
/* Let a host chip shrink with its slot even when its name has no break points. */
.jini-chat-pane .jini-composer-footer-leading > * {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
/* The mic is a fixed round control, not a text chip. Clipped to its own circle, its recording dot,
   which sits on the corner, showed as a notch. */
.jini-chat-pane .jini-composer-footer-leading > .jini-push-to-talk { overflow: visible; }

/* Give the fixed microphone its own flex item so a shrinking host chip cannot leave it
   underneath the picker. If the fixed controls fill the row, the picker and Send move together. */
.jini-chat-pane .jini-composer-footer:has(> .jini-composer-footer-leading > .jini-push-to-talk) {
  flex-wrap: wrap;
}
.jini-chat-pane .jini-composer-footer-leading:has(> .jini-push-to-talk) {
  display: contents;
}
.jini-chat-pane .jini-composer-footer-leading:has(> .jini-push-to-talk) > :not(.jini-push-to-talk, .jini-composer-attach) {
  flex: 1 1 0%;
  max-width: max-content;
}
/* NOT 'position: relative' — the discovery popover (below) anchors off '.jini-composer' itself
   (the nearest positioned ancestor once this wrapper opts out), not off this small trigger-button
   wrapper. Anchoring to the wrapper put the popover's bottom edge at the wrapper's own top edge —
   inside the footer, just below the textarea — so any popover taller than a couple of rows grew
   upward straight over the textarea and blocked clicks into it (reproduced live: Playwright's own
   click on the textarea failed with "intercepts pointer events" while the popover was open). */
.jini-chat-pane .jini-composer-discovery { display: inline-flex; }
.jini-chat-pane .jini-composer-discovery-menu,
.jini-chat-pane .jini-composer-slash-menu {
  position: absolute;
  z-index: 8;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 280px;
  overflow-y: auto;
  /* Hover/focus descriptions grow in flow; reserve the scrollbar's width before they overflow
     so the menu's content does not shift sideways when a classic scrollbar appears. */
  scrollbar-gutter: stable;
  padding: 8px;
  color: var(--jini-chat-text);
  background: var(--jini-chat-panel);
  border: 1px solid var(--jini-chat-border);
  border-radius: 10px;
  box-shadow: 0 12px 30px rgb(0 0 0 / 14%);
}
/* Both anchor off '.jini-composer' ('bottom: calc(100% + 6px)' = fully above the textarea AND the
   footer, not just above the trigger button) so the popover floats as a clean detached card instead
   of overlapping the input it sits next to. */
.jini-chat-pane .jini-composer-discovery-menu {
  inset-inline-start: 8px;
  bottom: calc(100% + 6px);
  width: min(280px, calc(100vw - 32px));
}
.jini-chat-pane .jini-composer-slash-menu {
  inset-inline: 8px;
  bottom: calc(100% + 6px);
}
.jini-chat-pane .jini-composer-discovery-group { display: flex; flex-direction: column; gap: 2px; }
.jini-chat-pane .jini-composer-discovery-group-label {
  padding: 6px 8px 2px;
  color: var(--jini-chat-muted);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: .08em;
  text-transform: uppercase;
}
.jini-chat-pane .jini-composer-discovery-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  width: 100%;
  padding: 7px 8px;
  color: inherit;
  text-align: start;
  background: transparent;
  border: 0;
  border-radius: 7px;
  cursor: pointer;
}
.jini-chat-pane .jini-composer-discovery-note {
  color: var(--jini-chat-muted);
  font-size: 11px;
}
.jini-chat-pane .jini-composer-discovery-item:hover {
  background: var(--jini-chat-panel);
}
.jini-chat-pane .jini-composer-discovery-item.is-active {
  color: var(--jini-chat-text-strong);
  background: var(--jini-chat-accent-soft);
  outline: 1px solid var(--jini-chat-accent);
  outline-offset: -1px;
  box-shadow: inset 3px 0 0 var(--jini-chat-accent);
}
.jini-chat-pane .jini-composer-discovery-item small { color: var(--jini-chat-muted); }
.jini-chat-pane .jini-composer-discovery-item.jini-composer-plus-row { flex-direction: row; align-items: center; gap: 8px; }
.jini-chat-pane .jini-composer-plus-rows { display: flex; flex-direction: column; gap: 2px; padding-inline-start: 12px; }
.jini-chat-pane .jini-composer-plus-row-label { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.jini-chat-pane .jini-composer-plus-switch {
  flex: none;
  width: 26px;
  height: 14px;
  border: 1px solid var(--jini-chat-border);
  border-radius: 999px;
  background: radial-gradient(circle at 6px 50%, var(--jini-chat-muted) 4px, transparent 5px);
}
.jini-chat-pane .jini-composer-plus-switch[data-on='true'] {
  border-color: var(--jini-chat-accent);
  background: radial-gradient(circle at 18px 50%, var(--jini-chat-accent) 4px, transparent 5px);
}
/* The full description used to print under every row unconditionally, which is why the palette
   grew to dozens of multi-line rows on a bare "/" — kept in the accessibility tree at rest (never
   'display: none', which most screen readers drop from that tree) so 'aria-describedby' keeps
   resolving whether or not anything is hovering.
   FIXED (was: opacity-only toggle, THEN an absolutely-positioned overlay) — two owner-reported
   bugs in sequence on the same element:
   1. 'opacity: 0' alone hides a box visually but does not remove it from layout, so an
      absolutely-positioned tooltip sized to its full natural content height (routinely 50-260px
      for a real description) still counted toward its scrolling ancestor's scrollable overflow
      region while invisible ('scrollHeight' measured 501px against a 242px 'clientHeight' for a
      6-row list), leaving a blank scrollable gap after the last real row. Fixed by collapsing the
      box itself at rest ('max-height: 0; overflow: hidden;'), not just hiding it — carried
      forward below.
   2. That fix still left this 'position: absolute; top: 100%' of its own row (formerly anchored
      via 'position: relative' on '.jini-composer-discovery-item' above, now removed — nothing
      anchors off it anymore): 'z-index' only controls paint order, not which box a box is
      confined to, so on hover/focus the expanded tooltip painted directly over whichever row
      happened to sit below it in the SAME scrollable list (owner report: hovering "UI/UX Design
      (Skill)" covered the "/mcp" entry beneath it — not a stacking-order problem, a containment
      one). Fixed by dropping 'position: absolute' entirely: this is now a normal in-flow child of
      the row's own 'flex-direction: column' box, still collapsed to negligible size at rest via
      'max-height: 0; overflow: hidden;', but on hover/focus it grows the ROW's own height instead
      of floating a detached box over the next row — the popover's flex column (and every row
      below) gets pushed down to make room, so it can never occlude a sibling item. This also
      retires the panel-styled "floating card" look (background/border/shadow): an in-flow caption
      reads correctly with the row's own muted small-text convention above, and dropping it removes
      the last reason this needed its own stacking context. 'pointer-events: none' is kept for
      parity even though nothing sits under it to protect anymore. */
.jini-chat-pane .jini-composer-discovery-description {
  width: 100%;
  max-height: 0;
  padding: 0;
  overflow: hidden;
  color: var(--jini-chat-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.4;
  white-space: normal;
  opacity: 0;
  pointer-events: none;
  transition: opacity .12s ease;
}
.jini-chat-pane .jini-composer-discovery-item:hover .jini-composer-discovery-description,
.jini-chat-pane .jini-composer-discovery-item:focus-visible .jini-composer-discovery-description {
  max-height: none;
  padding-top: 2px;
  overflow: visible;
  opacity: 1;
}
/* '<code>'/'<small>' both default to the browser's UA styling (monospace at an unrelated size)
   with nothing here overriding it — computed font-SIZE happened to already match the row label
   (13.5px), so the visible mismatch is font-FAMILY: raw monospace next to the label's sans-serif
   stack reads as a different, larger type scale even at equal size. Inheriting the row's own font
   puts both on one consistent scale. */
.jini-chat-pane .jini-composer-slash-argument,
.jini-chat-pane .jini-composer-slash-confirm-badge {
  font-family: inherit;
  font-size: inherit;
  font-weight: 400;
  color: var(--jini-chat-muted);
}
/* Keep focus visible on the adjacent control when tabbing to the clipped native input. */
.jini-chat-pane .jini-composer-file-input:focus-visible + .jini-composer-attach {
  outline: 2px solid currentColor;
  outline-offset: -2px;
}
.jini-chat-pane .jini-composer-file-input {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  clip-path: inset(50%);
}
/* 28px: the footer's smallest hit target, matching the push-to-talk mic beside it. */
.jini-chat-pane .jini-composer-attach {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  color: var(--jini-chat-muted);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 8px;
  cursor: pointer;
}
.jini-chat-pane .jini-composer-attach:hover:not(:disabled) {
  color: var(--jini-chat-text);
  background: var(--jini-chat-panel);
  border-color: var(--jini-chat-border);
}
.jini-chat-pane .jini-composer-attach:focus-visible { outline: 2px solid var(--jini-chat-accent); outline-offset: 1px; }
.jini-chat-pane .jini-composer-attach:disabled { opacity: .45; cursor: default; }
/* The working-directory trigger button reuses '.jini-composer-attach' itself (Composer.tsx) rather
   than a class duplicated here, so it is byte-identical in size/hit-area/hover/focus to its
   neighbour rather than an approximation that could drift out of sync. Only the wrapper and its
   popover are new. NOT 'position: relative' on the wrapper, for the same reason noted above
   '.jini-composer-discovery': the popover's un-measured first paint (before the layout effect sets
   its 'position: fixed' inline style) falls back to this rule's 'position: absolute', which needs
   '.jini-composer' itself — the nearest positioned ancestor — not this wrapper, to anchor against. */
.jini-chat-pane .jini-composer-workdir { display: inline-flex; }
.jini-chat-pane .jini-composer-workdir-panel {
  position: absolute;
  z-index: 8;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px;
  background: var(--jini-chat-panel);
  border: 1px solid var(--jini-chat-border);
  border-radius: 10px;
  box-shadow: 0 12px 30px rgb(0 0 0 / 14%);
}
.jini-chat-pane .jini-composer-workdir-input {
  flex: 1;
  min-width: 160px;
  padding: 6px 8px;
  color: var(--jini-chat-text);
  font: inherit;
  background: var(--jini-chat-subtle);
  border: 1px solid var(--jini-chat-border);
  border-radius: 6px;
}
.jini-chat-pane .jini-composer-workdir-confirm {
  padding: 6px 10px;
  color: var(--jini-chat-panel);
  white-space: nowrap;
  background: var(--jini-chat-text-strong);
  border: 0;
  border-radius: 6px;
  cursor: pointer;
}
/* \`.jini-icon-spin\` is \`<Icon name="spinner">\` (the tool-row "Running" badge). Its keyframes used to
   live only in reference.css, which no host imports, so the badge sat still. */
.jini-composer-spinner,
.jini-runtime-spinner,
.jini-icon-spin { animation: jini-chat-spin .8s linear infinite; }
.jini-runtime-loading { flex: none; color: var(--jini-chat-text); }
@media (prefers-reduced-motion: reduce) {
  .jini-runtime-spinner, .jini-runtime-loading { animation: none; }
}
@keyframes jini-chat-spin { to { transform: rotate(360deg); } }
/* The model/effort cluster sits at the trailing edge beside send (owner, 2026-10-18); the "+"
   stays at the start. The auto margin takes the free space, and gives it back first when a narrow
   bar needs the room for the model label. */
.jini-chat-pane .jini-composer-footer-accessories {
  display: flex;
  /* Keep the runtime icon, picker chevrons and bounded effort trigger clear of Send. */
  min-width: min-content;
  margin-left: auto;
}
/* Reserve the picker minimum plus all actions before sharing spare room with the leading slot. */
.jini-chat-pane .jini-composer-footer-trailing {
  display: flex;
  flex: 1 1 0%;
  align-items: center;
  gap: 2px;
  min-width: min-content;
  max-width: max-content;
  margin-left: auto;
}
/* Always pushed to the trailing edge. This also covers a footer with no attach/accessory controls
   before the send group (a public visitor chat), which would otherwise leave the lone send button
   at the start of the row. */
.jini-chat-pane .jini-composer-send-group {
  display: flex;
  flex: none;
  gap: 4px;
  margin-left: auto;
}
/* After the cluster, the send group sits right beside it instead of splitting the free space. */
.jini-chat-pane .jini-composer-footer-accessories ~ .jini-composer-send-group { margin-left: 0; }
/* Send and Stop share one shape: a 28px round button, not a 32px block. The owner found the solid
   squares took more room than they needed (2026-12-14). Send is the one filled control on the row,
   in the theme accent, so it still reads as the primary action. Inverse ink: the icon takes the
   panel colour rather than a fixed white. A host dark theme flips the fill, and fixed white icons
   then drew a blank white square (owner report, 2026-10-21). */
.jini-chat-pane .jini-composer-send {
  display: grid;
  flex: none;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  /* A host may set --jini-chat-send-fill and --jini-chat-send-ink apart from the accent. */
  color: var(--jini-chat-send-ink, var(--jini-chat-panel));
  background: var(--jini-chat-send-fill, var(--jini-chat-accent));
  border: 0;
  border-radius: 999px;
  cursor: pointer;
  transition: background-color .12s ease, box-shadow .12s ease, color .12s ease;
}
.jini-chat-pane .jini-composer-send:focus-visible { outline: 2px solid var(--jini-chat-accent); outline-offset: 2px; }
.jini-chat-pane .jini-composer-send--send:hover:not(:disabled) {
  background: color-mix(in srgb, var(--jini-chat-send-fill, var(--jini-chat-accent)) 84%, var(--jini-chat-text-strong));
}
/* Nothing to send yet: the icon alone, in the theme's faint ink, so an empty composer carries no
   filled shape at all. */
.jini-chat-pane .jini-composer-send:disabled {
  color: var(--jini-chat-faint);
  background: transparent;
  cursor: default;
}
/* Stop is an outlined ring with the strong ink, not a second filled button: beside a follow-up Send
   it stays the quieter of the two, and alone it still reads as a button rather than a stray glyph. */
.jini-chat-pane .jini-composer-send--stop {
  color: var(--jini-chat-text-strong);
  background: var(--jini-chat-subtle);
  box-shadow: inset 0 0 0 1px var(--jini-chat-border-strong);
}
.jini-chat-pane .jini-composer-send--stop:hover:not(:disabled) {
  color: var(--jini-chat-accent);
  background: var(--jini-chat-accent-soft);
  box-shadow: inset 0 0 0 1px var(--jini-chat-accent);
}
@media (prefers-reduced-motion: reduce) {
  .jini-chat-pane .jini-composer-send { transition: none; }
}
.jini-chat-pane__workdir {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  padding: 5px 4px 0;
  color: var(--jini-chat-muted);
  font-size: 13px;
}
.jini-chat-pane__workdir code {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.jini-chat-pane .jini-working-dir-picker {
  position: relative;
  display: inline-flex;
  align-items: flex-start;
}
.jini-chat-pane .jini-working-dir-trigger-row {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.jini-chat-pane .jini-working-dir-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  color: var(--jini-chat-muted);
  background: transparent;
  border: 0;
  border-radius: 8px;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.jini-chat-pane .jini-working-dir-trigger:hover,
.jini-chat-pane .jini-working-dir-trigger:focus-visible {
  color: var(--jini-chat-text-strong);
  background: var(--jini-chat-subtle);
  outline: none;
}
.jini-chat-pane .jini-working-dir-trigger.invalid { color: var(--danger); }
.jini-chat-pane .jini-working-dir-trigger-icon { flex: 0 0 auto; opacity: .75; }
.jini-chat-pane .jini-working-dir-trigger.invalid .jini-working-dir-trigger-icon {
  color: var(--danger);
  opacity: 1;
}
.jini-chat-pane .jini-working-dir-trigger-label {
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.jini-chat-pane .jini-working-dir-trigger-chevron { flex: 0 0 auto; opacity: .55; }
.jini-chat-pane .jini-working-dir-panel,
.jini-chat-pane .jini-working-dir-flyout {
  position: absolute;
  z-index: 90;
  display: flex;
  flex-direction: column;
  min-width: 210px;
  padding: 5px;
  background: var(--jini-chat-panel);
  border: 1px solid var(--jini-chat-border-strong);
  border-radius: 12px;
  box-shadow: 0 1px 2px rgba(0, 0, 0, .04), 0 10px 28px -10px rgba(0, 0, 0, .18);
}
.jini-chat-pane .jini-working-dir-panel {
  top: calc(100% + 6px);
  left: 0;
}
.jini-chat-pane .jini-working-dir-panel.up {
  top: auto;
  bottom: calc(100% + 6px);
}
.jini-chat-pane .jini-working-dir-item {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  min-height: 32px;
  padding: 0 9px;
  color: var(--jini-chat-text-strong);
  background: transparent;
  border: 0;
  border-radius: 8px;
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.jini-chat-pane .jini-working-dir-item:hover,
.jini-chat-pane .jini-working-dir-item:focus-visible,
.jini-chat-pane .jini-working-dir-recent-item:hover,
.jini-chat-pane .jini-working-dir-recent-item:focus-visible {
  background: var(--jini-chat-subtle);
  outline: none;
}
.jini-chat-pane .jini-working-dir-item-icon { flex: 0 0 auto; opacity: .8; }
.jini-chat-pane .jini-working-dir-item > span {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.jini-chat-pane .jini-working-dir-item-chevron { margin-left: auto; opacity: .55; }
.jini-chat-pane .jini-working-dir-submenu-row { position: relative; }
.jini-chat-pane .jini-working-dir-flyout {
  top: -5px;
  left: 100%;
  z-index: 91;
  min-width: 220px;
  max-width: 320px;
  margin-left: 4px;
}
.jini-chat-pane .jini-working-dir-flyout.up { top: auto; bottom: -5px; }
.jini-chat-pane .jini-working-dir-flyout::before {
  position: absolute;
  top: 0;
  left: -8px;
  width: 8px;
  height: 100%;
  content: "";
}
.jini-chat-pane .jini-working-dir-recent-item {
  appearance: none;
  display: grid;
  grid-template-rows: auto auto;
  grid-template-columns: auto 1fr;
  align-items: center;
  width: 100%;
  min-height: 36px;
  padding: 4px 9px;
  color: var(--jini-chat-text-strong);
  background: transparent;
  border: 0;
  border-radius: 8px;
  font: inherit;
  text-align: left;
  cursor: pointer;
  column-gap: 9px;
}
.jini-chat-pane .jini-working-dir-recent-item .jini-working-dir-item-icon {
  grid-row: 1 / span 2;
}
.jini-chat-pane .jini-working-dir-recent-name,
.jini-chat-pane .jini-working-dir-recent-path {
  grid-column: 2;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.jini-chat-pane .jini-working-dir-recent-name { font-size: 13px; }
.jini-chat-pane .jini-working-dir-recent-path {
  color: var(--jini-chat-muted);
  font-size: 11px;
  opacity: .7;
}
.jini-chat-pane .jini-working-dir-empty {
  padding: 8px 10px;
  color: var(--jini-chat-muted);
  font-size: 12px;
  white-space: nowrap;
  opacity: .7;
}
/* Composer-bar runtime row: [agent icon] [model ⌄] [effort ⌄] -- compact, borderless, muted text.
   The icon opens the runtime popover; model and effort each open a drop-up (RuntimeDropUp). */
.jini-runtime-picker {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
}
.jini-runtime-trigger,
.jini-runtime-dropup-trigger {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 28px;
  min-width: 0;
  padding: 3px 4px;
  color: var(--jini-chat-muted);
  background: transparent;
  border: 0;
  border-radius: 8px;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.jini-runtime-trigger { gap: 6px; padding: 3px; }
/* The model label truncates, but the trigger keeps room for its chevron and a few characters;
   at the shared 'min-width: 0' it shrank to 12px and the chevron spilled onto the effort label. */
.jini-runtime-picker .jini-runtime-dropup-trigger { min-width: 4.5em; }
/* In the composer footer the row never wraps, so the floor is just the chevron and about one
   character of label: tight enough that Send, Stop and a whole effort label still fit at a 320px dock. */
.jini-chat-pane .jini-composer-footer .jini-runtime-picker .jini-runtime-dropup-trigger { min-width: 2.5em; }
/* Local mode's trigger is the icon alone, so it has nothing to give way: shrunk under the shared
   \`min-width: 0\` on a narrow bar, the 22px icon spilled over the model/effort labels beside it
   (owner report, 2026-10-21). API mode keeps shrinking -- its model label ellipsizes. */
.jini-runtime-trigger--icon-only { flex: none; }
.jini-runtime-trigger:hover,
.jini-runtime-dropup-trigger:hover,
.jini-runtime-dropup-trigger[aria-expanded="true"] { color: var(--jini-chat-text); background: var(--jini-chat-subtle); }
.jini-runtime-trigger:focus-visible,
.jini-runtime-dropup-trigger:focus-visible { outline: 2px solid var(--jini-chat-accent); outline-offset: 1px; }
/* 'contents' so the hidden name (absolutely positioned) adds no flex gap beside the icon-only
   local trigger, and the API-mode model label is a direct, shrinkable flex item. */
.jini-runtime-trigger__copy { display: contents; }
/* Kept in the text (see the component), not shown: the icon already names the agent. */
.jini-runtime-trigger__copy strong {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
.jini-runtime-trigger__copy small,
.jini-runtime-dropup-trigger__label {
  overflow: hidden;
  max-width: 180px;
  font-size: inherit;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* In the composer footer: one clamped line that may break anywhere, so its min-content is one
   character and the model trigger's own 2.5em floor (above) is what the row must fit, not the
   label's full text. */
.jini-chat-pane .jini-composer-footer-trailing .jini-runtime-dropup-trigger__label {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 1;
  white-space: normal;
  word-break: break-all;
}
/* In a composer with room, the model name may run as wide as the model list it opens (260px),
   past the shared 180px, so the chosen model can be read. A narrow bar still shrinks it. */
.jini-chat-pane .jini-composer-footer-trailing .jini-runtime-dropup-trigger__label { max-width: 260px; }
.jini-runtime-trigger__chevron { flex: none; }
/* The effort label is short; the model label is the one that gives way on a narrow bar. */
.jini-runtime-dropup-trigger--effort { flex: none; }
/* Reserve the effort's intrinsic width up to the label cap. This keeps common levels whole
   (owner report, 2026-12-14: at 320px with a draft High read "Hi…") while leaving space for the
   model's minimum and the fixed action group even with a long host label. */
.jini-chat-pane .jini-composer-footer .jini-runtime-picker .jini-runtime-dropup-trigger--effort { flex: none; min-width: max-content; }
.jini-chat-pane .jini-composer-footer-trailing .jini-runtime-dropup-trigger--effort .jini-runtime-dropup-trigger__label {
  display: block;
  max-width: 5em;
  white-space: nowrap;
}
.jini-runtime-dropup {
  /* Local covers scroll away to reveal a shadow only at edges with more choices. */
  --dropup-surface: var(--jini-chat-popover-bg, var(--jini-chat-panel));
  --dropup-shadow: color-mix(in srgb, var(--jini-chat-text) 18%, transparent);
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 4px;
  color: var(--jini-chat-text);
  background:
    linear-gradient(var(--dropup-surface) 50%, transparent) top / 100% 24px no-repeat local,
    linear-gradient(transparent, var(--dropup-surface) 50%) bottom / 100% 24px no-repeat local,
    linear-gradient(var(--dropup-shadow), transparent) top / 100% 10px no-repeat scroll,
    linear-gradient(transparent, var(--dropup-shadow)) bottom / 100% 10px no-repeat scroll,
    var(--dropup-surface);
  border: 1px solid var(--jini-chat-border);
  border-radius: 10px;
  box-shadow: var(--jini-chat-popover-shadow, 0 18px 46px rgba(13, 12, 10, .15), 0 2px 8px rgba(13, 12, 10, .06));
  font-size: 13px;
  line-height: 1.4;
}
.jini-runtime-dropup__note {
  padding: 4px 10px 6px;
  color: var(--jini-chat-muted);
  font-size: 11.5px;
}
.jini-runtime-dropup__footer {
  margin-top: 4px;
  padding-top: 4px;
  border-top: 1px solid var(--jini-border, rgba(127, 127, 127, 0.25));
}
.jini-runtime-dropup__item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 32px;
  padding: 6px 10px;
  color: inherit;
  background: transparent;
  border: 0;
  border-radius: 6px;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.jini-runtime-dropup__item:hover,
.jini-runtime-dropup__item:focus-visible { background: var(--jini-chat-subtle); outline: none; }
.jini-runtime-dropup__item.is-active { font-weight: 600; }
.jini-runtime-dropup__item-label { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.jini-runtime-agent-icon.agent-icon { flex: 0 0 auto; object-fit: contain; }
.jini-runtime-agent-icon.agent-icon-mono {
  display: inline-block;
  background-color: currentColor;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  -webkit-mask-position: center;
  mask-position: center;
  -webkit-mask-size: contain;
  mask-size: contain;
}
.jini-runtime-agent-icon.agent-icon-fallback {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--jini-chat-muted);
  background: var(--jini-chat-subtle);
  border: 1px solid var(--jini-chat-border);
  border-radius: 6px;
  font-weight: 700;
}
/* This sheet loads after the host's, so the popover's palette must weigh nothing
   for a host's single class to replace it. */
:where(.jini-runtime-popover) {
  --jini-chat-panel: #fdfcfa;
  --jini-chat-text: #1a1916;
  --jini-chat-text-strong: #0d0c0a;
  --jini-chat-muted: #6e6b65;
  --jini-chat-faint: #8a877f;
  --jini-chat-border: #e1e5eb;
  --jini-chat-border-soft: #edf0f4;
  --jini-chat-subtle: #f4f5f7;
}
.jini-runtime-popover {
  box-sizing: border-box;
  padding: 8px;
  color: var(--jini-chat-text);
  background: var(--jini-chat-panel);
  border: 1px solid var(--jini-chat-border);
  border-radius: 12px;
  box-shadow: var(--jini-chat-popover-shadow, 0 18px 46px rgba(13, 12, 10, .15), 0 2px 8px rgba(13, 12, 10, .06));
  font-family: var(--jini-chat-font-body, -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", "Noto Sans", Roboto, "Helvetica Neue", Arial, sans-serif);
  font-size: 13.5px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
/* Keep secondary folder text at full contrast on the dark hover surface. */
:where([data-color-scheme="dark"], [data-theme="dark"]) .jini-chat-pane
  :is(.jini-working-dir-recent-path, .jini-working-dir-empty) {
  opacity: 1;
}
/* Both inline and portaled menus need local defaults because their light defaults
   take precedence over inherited variables. Keep the selector weight at one class
   for the pane and at zero for the popover, matching each one's light defaults. */
:where([data-color-scheme="dark"], [data-theme="dark"]) .jini-chat-pane,
:where([data-color-scheme="dark"], [data-theme="dark"]) :where(.jini-runtime-popover),
.jini-chat-pane:where([data-color-scheme="dark"], [data-theme="dark"]),
:where(.jini-runtime-popover):where([data-color-scheme="dark"], [data-theme="dark"]) {
  color-scheme: dark;
  --jini-chat-bg: var(--jini-bg, #171717);
  --jini-chat-panel: var(--jini-bg-panel, #242424);
  --jini-chat-text: var(--jini-text, #f0f0f0);
  --jini-chat-text-strong: var(--jini-chat-text);
  --jini-chat-muted: var(--jini-text-muted, #b3b3b3);
  --jini-chat-faint: var(--jini-chat-muted);
  --jini-chat-border: var(--jini-border, #454545);
  --jini-chat-border-strong: color-mix(in srgb, var(--jini-chat-border) 75%, var(--jini-chat-text));
  --jini-chat-border-soft: var(--jini-chat-border);
  --jini-chat-subtle: color-mix(in srgb, var(--jini-chat-panel) 90%, var(--jini-chat-text));
  --jini-chat-accent: var(--jini-accent, #e0e0e0);
  --jini-chat-accent-soft: var(--jini-chat-subtle);
  --jini-chat-danger: var(--jini-danger, #ff8b80);
}
.jini-runtime-popover__head {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 12px 12px;
  border-bottom: 1px solid var(--jini-chat-border-soft);
}
.jini-runtime-popover__head strong { color: var(--jini-chat-text-strong); font-size: 14px; font-weight: 650; }
.jini-runtime-popover__head span { color: var(--jini-chat-muted); font-size: 12px; }
.jini-runtime-mode,
.jini-runtime-agent,
.jini-runtime-rescan {
  display: flex;
  align-items: center;
  gap: 11px;
  box-sizing: border-box;
  width: 100%;
  min-height: 40px;
  padding: 8px 11px;
  color: var(--jini-chat-text);
  background: transparent;
  border: 0;
  border-radius: 8px;
  text-align: left;
  cursor: pointer;
}
.jini-runtime-mode:hover,
.jini-runtime-agent:hover:not(:disabled),
.jini-runtime-rescan:hover:not(:disabled) { background: var(--jini-chat-subtle); }
.jini-runtime-mode.is-active { font-weight: 650; }
.jini-runtime-mode:disabled,
.jini-runtime-agent:disabled,
.jini-runtime-rescan:disabled { color: var(--jini-chat-faint); cursor: default; }
.jini-runtime-mode__meta,
.jini-runtime-agent__status {
  margin-left: auto;
  color: var(--jini-chat-muted);
  font-size: 12px;
  white-space: nowrap;
}
/* A status is one line that gives way to the agent name: a long CLI version or diagnostic
   ellipsizes, and the row's title holds the full text. */
.jini-runtime-agent__status {
  min-width: 0;
  max-width: 50%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.jini-runtime-check { flex: 0 0 auto; color: var(--jini-chat-text); }
/* Matches .jini-message-attachment-chip/.jini-md-table-expand's pill chrome (same
   background/border/radius formula) so this reads as the same badge language already used
   elsewhere in the pane, not a new one. Sits between the agent name and its status column —
   flex: 0 0 auto keeps it from stretching or shrinking when the row is tight. */
.jini-runtime-agent__badge {
  flex: 0 0 auto;
  padding: 2px 8px;
  color: var(--jini-chat-muted);
  background: var(--jini-chat-subtle);
  border: 1px solid var(--jini-chat-border);
  border-radius: 999px;
  font-size: 10px;
  font-weight: 500;
  white-space: nowrap;
}
.jini-runtime-section-label {
  padding: 12px 11px 5px;
  color: var(--jini-chat-muted);
  font-size: 11px;
  font-weight: 650;
  letter-spacing: .08em;
  text-transform: uppercase;
}
.jini-runtime-agent.is-active { background: transparent; }
.jini-runtime-agent__copy {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}
.jini-runtime-agent__copy strong { font-size: 13.5px; font-weight: 500; }
/* An agent's full-access note (FullAccessNoteTip): a danger-tinted warning icon whose InfoTip holds
   the text, in place of the paragraph that squeezed the composer row. 24px hit target; flex: none
   so it never shrinks or wraps the row. The popover is portalled out of .jini-chat-pane, hence the
   fallback colour. */
.jini-runtime-access-note { display: inline-flex; flex: none; }
.jini-runtime-access-note .info-tip { margin-left: 0; }
.jini-runtime-access-note .info-tip-icon,
.jini-runtime-access-note .info-tip:hover .info-tip-icon,
.jini-runtime-access-note .info-tip:focus-within .info-tip-icon {
  width: 24px;
  height: 24px;
  color: var(--jini-chat-danger, #c9363b);
  border-radius: 6px;
}
.jini-runtime-access-note .info-tip-icon:hover { background: var(--jini-chat-subtle); }
.jini-runtime-access-note .info-tip-icon:focus-visible { outline: 2px solid var(--jini-chat-accent); outline-offset: 1px; border-radius: 6px; }
/* The note's icon sits beside its radio, not inside it (a control may not nest in a button). */
.jini-runtime-agent-row { display: flex; align-items: center; }
.jini-runtime-agent-row > .jini-runtime-agent { flex: 1; min-width: 0; }
.jini-runtime-agent-row > .jini-runtime-access-note { margin-right: 4px; }
.jini-runtime-empty { padding: 10px 11px; color: var(--jini-chat-muted); font-size: 12px; }
.jini-runtime-models {
  display: flex;
  flex-direction: column;
  gap: 9px;
  margin-top: 5px;
  padding: 10px 11px 8px;
  border-top: 1px dashed var(--jini-chat-border);
}
.jini-runtime-select {
  display: flex;
  flex-direction: column;
  gap: 5px;
  color: var(--jini-chat-muted);
  font-size: 13px;
}
/*
 * The BYOK model, rendered as a value rather than a control — see RuntimeByokDetails for why it
 * is not a disabled select. It occupies the same box the sibling selects do so the row still
 * reads as part of the same list, but carries no border: a bordered box with no affordance is
 * exactly the "looks editable, isn't" shape the plain text exists to avoid.
 */
/*
 * The BYOK model list, which CustomSelect portals to document.body. runtimePopoverPosition puts
 * the runtime popover at z-index 1000; the shared .jini-select-menu default is 60, which is right
 * everywhere else and puts this menu behind the very popover that opened it. One above the
 * popover, not far above: it must clear its own surface and nothing else.
 */
.jini-select-menu.jini-runtime-model-menu {
  z-index: 1001;
}
.jini-runtime-byok-model strong {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  min-height: 40px;
  padding: 7px 10px;
  color: var(--jini-chat-text);
  font-weight: 600;
  word-break: break-all;
}
/*
 * Tool-call cards (ToolCard.tsx) and the per-turn usage summary (MessageRow.tsx) ship no CSS of
 * their own — see this file's own header note on why the package supplies a default theme at all.
 * Collapsed by default (.op-card-head is the only always-visible part), so a run with a dozen tool
 * calls reads as a dozen one-line rows, not a page of raw JSON.
 */
.jini-chat-pane .jini-message-tools {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}
.jini-chat-pane .op-card {
  border: 1px solid var(--jini-chat-border);
  border-radius: var(--radius);
  background: var(--jini-chat-subtle);
  overflow: hidden;
  font-size: 13px;
}
.jini-chat-pane .op-card-head {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  background: none;
  border: 0;
  font: inherit;
  text-align: left;
  cursor: pointer;
  color: inherit;
}
/* The to-do head holds its own toggle button: without this it keeps the browser's button face
   (low contrast in dark) and only takes the width of its text. */
.jini-chat-pane .jini-op-todo-toggle {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 0;
  background: none;
  border: 0;
  font: inherit;
  text-align: left;
  color: inherit;
  cursor: pointer;
}
.jini-chat-pane .jini-op-status { display: inline-flex; flex-shrink: 0; }
.jini-chat-pane .jini-op-status-ok { color: #4e875f; }
.jini-chat-pane .op-status-error { color: var(--danger); }
.jini-chat-pane .jini-op-status-retried,
.jini-chat-pane .jini-op-status-declined,
.jini-chat-pane .jini-op-status-unknown { color: var(--jini-chat-muted); }
.jini-chat-pane .jini-op-status-running { color: var(--jini-chat-accent); }
/* The name truncates before the target does (owner bug 11-01: "Content Read Content…" squeezed the
   target out — the target was flex: 1 with a 0 basis beside a name that would not shrink). A generic
   row's target (.op-target, ToolCard's ToolRowHead) keeps its own width up to 35% of the row; both
   carry their full text as a title. Family cards keep .op-meta filling the row after a short name.
   35%, not 40%: on the ~333px dock 40% still cut "Content Post Update" to "Content Post Upd…"
   (checked in Chrome 11-01); 35% shows the whole name and ~12 characters of target. */
.jini-chat-pane .op-title {
  font-weight: 600;
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.jini-chat-pane .shimmer-text { animation: jini-chat-shimmer 1.6s ease-in-out infinite; }
@keyframes jini-chat-shimmer { 0%, 100% { opacity: 1; } 50% { opacity: .45; } }
@media (prefers-reduced-motion: reduce) { .jini-chat-pane .shimmer-text { animation: none; opacity: .6; } }
.jini-chat-pane .jini-op-meta {
  color: var(--jini-chat-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}
.jini-chat-pane .jini-op-meta.jini-op-target { flex: 0 0 auto; max-width: 35%; }
/* ToolRowHead's "Tool call · " prefix: screen readers still hear it, the ~333px dock row doesn't spend
   half its width on it (owner bug 11-01). Clipped, never display:none, so it stays in the accessible name. */
.jini-chat-pane .jini-op-sr-prefix {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  clip-path: inset(50%);
}
.jini-chat-pane .jini-op-expand-chev { flex-shrink: 0; margin-left: auto; color: var(--jini-chat-faint); }
/* Collapsed by default: 0 max-height clips the inner content, no display:none — keeps the height
   transition instead of an instant jump cut. */
.jini-chat-pane .accordion-collapsible { max-height: 0; overflow: hidden; transition: max-height .15s ease; }
.jini-chat-pane .accordion-collapsible.open { max-height: 480px; overflow-y: auto; }
.jini-chat-pane .jini-accordion-collapsible-inner { padding: 0 10px 10px; }
.jini-chat-pane .jini-op-card-detail { display: flex; flex-direction: column; gap: 6px; }
.jini-chat-pane .jini-op-path,
.jini-chat-pane .jini-op-command,
.jini-chat-pane .op-output {
  font-family: var(--jini-chat-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 12px;
  background: var(--jini-chat-panel);
  border: 1px solid var(--jini-chat-border);
  border-radius: 6px;
  padding: 6px 8px;
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
}
/* A failed call's output (ToolCard.tsx's ToolOutput). */
.jini-chat-pane .op-output--error { border-color: var(--danger); }
.jini-chat-pane .jini-op-error-caption { font-size: 12px; font-weight: 600; color: var(--danger); }
/* The "Waiting for the result or answer…" / "Finished with no output." line in an expanded tool row (ToolCard.tsx's ToolCallDetail). */
.jini-chat-pane .jini-op-detail-note { margin: 0; font-size: 12px; color: var(--jini-chat-muted); }
.jini-chat-pane .jini-op-retry-call {
  margin-top: 4px;
  border: 1px solid var(--jini-chat-border-strong);
  border-radius: 6px;
  background: var(--jini-chat-panel);
  color: inherit;
  font: inherit;
  font-size: 12px;
  padding: 2px 8px;
  cursor: pointer;
}
.jini-chat-pane .jini-op-open {
  border: 1px solid var(--jini-chat-border-strong);
  border-radius: 6px;
  background: var(--jini-chat-panel);
  padding: 2px 8px;
  font-size: 11px;
  cursor: pointer;
}
/* The "Done · 6m 29s · 2612 out · $0.4028" line — real numbers from the run's own kind:'usage' event. */
.jini-chat-pane .jini-message-usage {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--jini-chat-muted);
  margin-top: 2px;
}
.jini-chat-pane .jini-message-usage-dot { font-size: 8px; color: #4e875f; }
/* toolCallDisplay 'collapsed' (ToolCallGroup.tsx): one quiet line per turn, cards open under it. */
.jini-chat-pane .jini-tool-group { display: flex; flex-direction: column; gap: 6px; width: 100%; }
.jini-chat-pane .jini-tool-group__toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  align-self: flex-start;
  max-width: 100%;
  padding: 2px 0;
  background: none;
  border: 0;
  font: inherit;
  font-size: 12px;
  color: var(--jini-chat-muted);
  cursor: pointer;
}
.jini-chat-pane .jini-tool-group__toggle:hover { color: inherit; }
.jini-chat-pane .jini-tool-group__toggle:focus-visible { outline: 2px solid var(--jini-chat-accent); outline-offset: 2px; border-radius: 4px; }
.jini-chat-pane .jini-tool-group__label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* Red on the failure itself: the "{count} failed" part, or the failure-only layout's own label. */
.jini-chat-pane .jini-tool-group__failed,
.jini-chat-pane .jini-tool-group[data-failed="true"] > .jini-tool-group__label { color: var(--danger); }
/* showThinking (MessageRow.tsx's ThinkingBlock): the model's reasoning, folded, set apart from the answer. */
.jini-chat-pane .jini-message-thinking { font-size: 12px; color: var(--jini-chat-muted); }
.jini-chat-pane .jini-message-thinking > summary { cursor: pointer; width: fit-content; }
.jini-chat-pane .jini-message-thinking__text {
  margin-top: 4px;
  padding-left: 10px;
  border-left: 2px solid var(--jini-chat-border);
  white-space: pre-wrap;
  word-break: break-word;
}
/*
 * Fenced code block ('Markdown.tsx''s 'renderBlock' case 'code') and inline 'code' span visual
 * treatment — previously entirely unstyled (bare UA-default '<pre><code>', no background, border,
 * or padding; a downstream admin host's own stylesheet already flagged this gap in a note next to
 * its unrelated horizontal-scroll fix for the same element). Lives HERE, in the package's own
 * injected default theme, rather than in a host's stylesheet: a host CAN already remap the exact
 * '--jini-chat-*' custom properties this rule reads (one such host's '.admin-chat-dock .jini-chat-
 * pane' block already does, for every other rule in this file), so putting the fix here makes every
 * Jini host look correct by default AND lets a host match its own palette for free, with no new
 * host-side override rule needed at all — the reverse (host-only CSS) would leave every other
 * embedder of '@jini-ai/chat' with the same unstyled '<pre>' this fix exists to correct.
 * 'max-width'/'overflow-x' here duplicate (harmlessly) a narrower fix that same host's own
 * '.jini-message-content pre' rule already carries for its own fixed-width dock specifically — this
 * package cannot assume every host has that rule, so a real host-agnostic default belongs here too.
 * NOTE: this comment avoids backtick quoting on purpose — this whole stylesheet lives inside a JS
 * template literal, so a literal backtick here would terminate the string, not just this comment.
 */
.jini-chat-pane .jini-message-content pre {
  margin: 6px 0;
  max-width: 100%;
  overflow-x: auto;
  padding: 10px 12px;
  background: var(--jini-chat-subtle);
  border: 1px solid var(--jini-chat-border);
  border-radius: 8px;
  font-family: var(--jini-chat-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 12.5px;
  line-height: 1.5;
}
.jini-chat-pane .jini-message-content pre code {
  padding: 0;
  background: none;
  border: 0;
  color: inherit;
  font: inherit;
}
.jini-chat-pane .jini-message-content :not(pre) > code {
  padding: .15em .4em;
  background: var(--jini-chat-subtle);
  border: 1px solid var(--jini-chat-border);
  border-radius: 4px;
  font-family: var(--jini-chat-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: .9em;
}
/*
 * Copy affordance for a fenced code block ('Markdown.tsx''s 'CodeBlock'/'CopyCodeButton'). The
 * button lives in its own toolbar row fused to the TOP of the '<pre>' below, not overlaid on top
 * of the code itself — an overlay would sit over whatever text happens to render at that corner,
 * and '<pre>' already carries its own horizontal scrollbar along its own bottom edge, so a row
 * above it can never collide with that scrollbar either. '.jini-md-code-block' takes over the
 * '<pre>' rule's own top/bottom margin above so the two don't stack, and the toolbar/pre pair
 * share one rounded box (toolbar keeps the top corners, '<pre>' below loses them) instead of two
 * separately-bordered boxes stacked on each other.
 */
.jini-chat-pane .jini-message-content .jini-md-code-block {
  margin: 6px 0;
}
.jini-chat-pane .jini-message-content .jini-md-code-block pre {
  margin: 0;
  border-top: 0;
  border-top-left-radius: 0;
  border-top-right-radius: 0;
}
.jini-chat-pane .jini-md-code-toolbar {
  display: flex;
  justify-content: flex-end;
  padding: 3px;
  background: var(--jini-chat-code-toolbar-bg, var(--jini-chat-subtle));
  border: 1px solid var(--jini-chat-border);
  border-bottom: 0;
  border-radius: 8px 8px 0 0;
}
.jini-chat-pane .jini-md-code-copy {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  color: var(--jini-chat-faint);
  background: none;
  border: 0;
  border-radius: 6px;
  cursor: pointer;
}
.jini-chat-pane .jini-md-code-copy:hover { color: var(--jini-chat-muted); background: var(--jini-chat-border); }
.jini-chat-pane .jini-md-code-copy:focus-visible { outline: 2px solid var(--jini-chat-accent); outline-offset: 1px; }
/* The small arrow after a link to the owner's own site/admin ('MarkdownLink.tsx'): the link text
   navigates this tab, the arrow opens a new one. Kept faint so it reads as an aside to the link, not
   a second link; 'currentColor' on the glyph follows it. */
.jini-chat-pane .jini-md-link-newtab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-left: 2px;
  padding: 1px;
  color: var(--jini-chat-faint);
  text-decoration: none;
  border-radius: 4px;
  vertical-align: baseline;
}
.jini-chat-pane .jini-md-link-newtab:hover { color: var(--jini-chat-muted); background: var(--jini-chat-border); }
.jini-chat-pane .jini-md-link-newtab:focus-visible { outline: 2px solid var(--jini-chat-accent); outline-offset: 1px; }
/*
 * GFM pipe tables ('Markdown.tsx''s 'TableBlock') use the ONE dashboard-table stylesheet
 * (@jini-ai/ui's data-table.css, shipped as text by @jini-ai/core/text and embedded below as
 * DATA_TABLE_STYLES, since chat may import only core and protocol), the same rules A2UI data
 * tables and the charts table fallback draw with, so every table in the pane looks alike. The pane
 * maps the table tokens onto its own chat tokens. The table's scroll box ('.jini-md-table-wrap',
 * also '.jini-ui-data-table-scroll') scrolls internally in both axes instead of dragging
 * '.jini-message-list' sideways, and the "Expand table" button only renders ('TableBlock''s own
 * logic) once the table has genuinely overflowed that box.
 */
.jini-chat-pane {
  --jini-ui-table-bg: var(--jini-chat-panel);
  --jini-ui-table-text: var(--jini-chat-text);
  --jini-ui-table-muted: var(--jini-chat-muted);
  --jini-ui-table-border: var(--jini-chat-border);
  --jini-ui-table-radius: var(--jini-chat-radius);
  --jini-ui-table-focus: var(--jini-chat-accent);
}
${DATA_TABLE_STYLES}
.jini-md-table-block { margin: 2px 0; }
/*
 * Per-cell floor, not one table-wide number: a flat table minimum sized for a 2-column table would
 * crush a 5-column one, and one sized for 5 columns would force pointless overflow on a 2-column
 * table. Cells no longer wrap (the shared rules keep them on one line and truncate long text at
 * --jini-ui-table-cell-max-width), so overflow now follows real content width, which is what makes
 * 'scrollWidth > clientWidth' (and the "Expand table" button) come true in a narrow dock. This floor
 * only keeps a column of short values ("1", "-") from collapsing to a sliver next to its header;
 * it was 130px while cells wrapped, when it alone had to force that overflow.
 */
.jini-md-table th,
.jini-md-table td {
  min-width: 56px;
}
.jini-md-table-expand {
  margin-top: 4px;
  padding: 4px 10px;
  color: var(--jini-chat-muted);
  background: var(--jini-chat-panel);
  border: 1px solid var(--jini-chat-border);
  border-radius: 999px;
  font-size: 11px;
  cursor: pointer;
}
.jini-md-table-expand:hover { color: var(--jini-chat-text-strong); }
.jini-md-table-modal,
.jini-attachment-preview-dialog {
  color: var(--jini-chat-text);
  background: var(--jini-chat-panel);
  border: 1px solid var(--jini-chat-border);
  border-radius: 12px;
  box-shadow: var(--jini-chat-popover-shadow, 0 18px 46px rgba(13, 12, 10, .15), 0 2px 8px rgba(13, 12, 10, .06));
}
.jini-md-table-modal {
  max-width: min(90vw, 900px);
  max-height: 80vh;
  overflow: auto;
  /* The top padding gives the close button its own row, so the table's sticky header never covers it. */
  padding: 44px 20px 20px;
}
/* The pop-out shows the whole table: long text wraps instead of truncating, and the header stays
 * pinned while the dialog's own height scrolls the body. */
.jini-md-table-modal .jini-ui-data-table-scroll { max-height: calc(80vh - 88px); }
.jini-md-table-modal .jini-ui-data-table-cell-text { max-width: 32rem; white-space: normal; }
.jini-md-table-modal::backdrop,
.jini-attachment-preview-dialog::backdrop {
  background: rgba(0, 0, 0, .4);
}
.jini-md-table-modal-close {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 3;
  width: 28px;
  height: 28px;
  color: var(--jini-chat-muted);
  background: transparent;
  border: 0;
  border-radius: 6px;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}
.jini-md-table-modal-close:hover {
  color: var(--jini-chat-text-strong);
  background: var(--jini-chat-subtle);
}
@media (max-width: 560px) {
  .jini-chat-pane__header { padding-inline: 16px; }
  .jini-chat-pane .jini-message-list { padding-inline: 16px; }
  .jini-chat-pane__controls { padding-inline: 10px; }
}
/*
 * Attachment preview modal (MessageRow.tsx's chip -> AttachmentPreviewModal.tsx). Same
 * native-<dialog> shape as .jini-md-table-modal above (own box sized to content, not viewport;
 * ::backdrop dims the page), kept as its own class rather than reusing that one because the two
 * differ in intent: a table pop-out is a fixed-chrome expansion of content already on screen, this
 * is a general image/text/metadata viewer with its own header and a dedicated close control.
 */
.jini-attachment-preview-dialog {
  display: flex;
  flex-direction: column;
  width: min(90vw, 720px);
  max-height: 88vh;
  padding: 0;
}
.jini-attachment-preview-dialog.is-wide {
  width: min(94vw, 1200px);
}
.jini-attachment-preview-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--jini-chat-border-soft);
}
.jini-attachment-preview-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 650;
  color: var(--jini-chat-text-strong);
}
.jini-attachment-preview-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 26px;
  height: 26px;
  margin-left: auto;
  padding: 0;
  color: var(--jini-chat-muted);
  background: none;
  border: 0;
  border-radius: 6px;
  cursor: pointer;
}
.jini-attachment-preview-close:hover {
  color: var(--jini-chat-text-strong);
  background: var(--jini-chat-subtle);
}
.jini-attachment-preview-body {
  display: flex;
  flex: 1;
  min-height: 0;
  align-items: center;
  justify-content: center;
  padding: 16px;
  overflow: auto;
}
.jini-attachment-preview-image {
  display: block;
  max-width: 100%;
  max-height: calc(88vh - 90px);
  object-fit: contain;
  margin: auto;
}
.jini-attachment-preview-text-pane {
  display: flex;
  flex-direction: column;
  align-self: stretch;
  width: 100%;
  min-width: 0;
  min-height: 0;
}
.jini-attachment-preview-text,
.jini-attachment-preview-table-scroll {
  box-sizing: border-box;
  width: 100%;
  min-height: 0;
  max-height: calc(88vh - 90px);
  overflow: auto;
  color: var(--jini-chat-text);
  background: var(--jini-chat-subtle);
  border: 1px solid var(--jini-chat-border-soft);
  border-radius: 8px;
}
.jini-attachment-preview-text {
  /* Preserve this preview's wider fallback stack when the host does not supply a chat font. */
  --jini-chat-font-mono: var(--jini-theme-chat-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  margin: 0;
  padding: 12px;
  font-family: var(--jini-chat-font-mono);
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}
.jini-attachment-preview-text.is-nowrap {
  white-space: pre;
  word-break: normal;
}
.jini-attachment-preview-table-scroll table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 12px;
}
.jini-attachment-preview-table-scroll th,
.jini-attachment-preview-table-scroll td {
  padding: 6px 12px;
  border-bottom: 1px solid var(--jini-chat-border-soft);
  text-align: start;
  vertical-align: top;
  white-space: pre;
}
.jini-attachment-preview-table-scroll th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--jini-chat-panel);
  color: var(--jini-chat-text-strong);
}
.jini-attachment-preview-truncated,
.jini-attachment-preview-error {
  flex: none;
  width: 100%;
  margin-bottom: 8px;
  color: var(--jini-chat-muted);
  font-size: 11px;
  text-align: center;
}
.jini-attachment-preview-loading {
  color: var(--jini-chat-muted);
  font-size: 13px;
  font-style: italic;
}
.jini-attachment-preview-meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  max-width: 360px;
  color: var(--jini-chat-text);
  font-size: 13px;
}
.jini-attachment-preview-meta-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}
.jini-attachment-preview-meta-label {
  color: var(--jini-chat-muted);
}
.jini-attachment-preview-meta-note {
  margin-top: 6px;
  color: var(--jini-chat-muted);
  font-size: 12px;
}
/* Previous/next across a message's (or the composer's) images: a footer under the image, so the
 * buttons sit on the panel colour - readable over any picture - side by side in the bottom-right. */
/* A fixed stage while stepping: sized to each image, the dialog would resize and move the buttons
 * out from under the pointer between clicks. */
.jini-attachment-preview-dialog.has-nav .jini-attachment-preview-body {
  flex: 0 0 auto;
  height: min(calc(88vh - 152px), 480px);
}
.jini-attachment-preview-dialog.has-nav .jini-attachment-preview-image,
.jini-attachment-preview-dialog.has-nav .jini-attachment-preview-text {
  max-height: 100%;
}
.jini-attachment-preview-nav {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 10px 14px;
  border-top: 1px solid var(--jini-chat-border-soft);
}
.jini-attachment-preview-count {
  margin-right: auto;
  color: var(--jini-chat-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.jini-attachment-preview-step {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  padding: 0;
  color: var(--jini-chat-text-strong);
  background: var(--jini-chat-panel);
  border: 1px solid var(--jini-chat-border);
  border-radius: 8px;
  cursor: pointer;
}
.jini-attachment-preview-step:hover {
  background: var(--jini-chat-subtle);
  border-color: var(--jini-chat-border-strong);
}
.jini-attachment-preview-step:focus-visible {
  outline: 2px solid var(--jini-chat-accent);
  outline-offset: 2px;
}
/* Phones: 44px targets. The 26px close "x" keeps its size inside an invisible 44px area (centred,
   so it stays within the header's 12px/14px padding); the bordered previous/next buttons just grow. */
@media (max-width: 640px), (pointer: coarse) {
  .jini-attachment-preview-close { position: relative; }
  .jini-attachment-preview-close::before {
    content: '';
    position: absolute;
    top: 50%;
    left: 50%;
    width: 44px;
    height: 44px;
    transform: translate(-50%, -50%);
  }
  .jini-attachment-preview-step {
    width: 44px;
    height: 44px;
  }
}

.jini-composer-attachments { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
.jini-composer-attachments:empty { display: none; }
.jini-folder-chips { min-width: 0; max-width: 100%; color: var(--jini-chat-text); }
.jini-folder-chips__toggle, .jini-folder-chips__item { display: flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; }
.jini-folder-chips__toggle { border: 1px solid var(--jini-chat-border); border-radius: 8px; padding: 5px 8px; background: var(--jini-chat-subtle); color: inherit; cursor: pointer; }
.jini-folder-chips__toggle span { overflow-wrap: anywhere; min-width: 0; }
.jini-folder-chips__list { display: flex; flex-wrap: wrap; gap: 6px; padding: 0; margin: 6px 0 0; list-style: none; }
.jini-folder-chips__list:first-child { margin-top: 0; }
/* Same 14px inset as '.jini-composer-input' so chips line up with the placeholder, not the border.
   On the chips, not the shared row: the image tray beside them already carries its own padding. */
.jini-chat-pane .jini-composer-attachments .jini-folder-chips { padding: 8px 14px 0; }
/* Sent bubbles are right-aligned: keep the toggle at the right edge whether the list is open or not. */
.jini-chat-pane .jini-message-user .jini-folder-chips { display: flex; flex-direction: column; align-items: flex-end; }
.jini-chat-pane .jini-message-user .jini-folder-chips__list { justify-content: flex-end; }
.jini-folder-chips__item { padding: 4px 6px; border: 1px solid var(--jini-chat-border); border-radius: 6px; background: var(--jini-chat-subtle); }
.jini-folder-chips__name { min-width: 0; overflow-wrap: anywhere; }
.jini-folder-chips svg, .jini-folder-chips button { flex-shrink: 0; }
.jini-folder-chips__remove { display: inline-flex; padding: 4px; background: transparent; border: 0; color: inherit; cursor: pointer; }
.jini-folder-chips button:focus-visible { outline: 2px solid var(--jini-chat-accent); outline-offset: 2px; }
/* Approval cards: a usable card without reference.css. Zero specificity, so that sheet and any
   host rule always win. */
:where(.jini-chat-pane .jini-approval-card) {
  min-width: 0;
  padding: var(--jini-chat-approval-card-padding, 0.75rem);
  color: var(--jini-chat-approval-card-color, var(--jini-chat-text));
  background: var(--jini-chat-approval-card-background, var(--jini-chat-panel));
  border: 1px solid var(--jini-chat-border);
  border-inline-start: 2px solid var(--jini-chat-approval-card-accent, var(--jini-chat-accent));
  border-radius: var(--jini-chat-radius);
}
:where(.jini-chat-pane .jini-approval-card) :where(p, dl) { margin-block: 0.25rem; }
:where(.jini-chat-pane .jini-approval-card dl > div) { display: flex; flex-wrap: wrap; column-gap: 0.5rem; }
:where(.jini-chat-pane .jini-approval-card dt)::after { content: ':'; }
:where(.jini-chat-pane .jini-approval-card dd) { margin: 0; min-width: 0; overflow-wrap: anywhere; }
:where(.jini-chat-pane .jini-approval-title) { font-weight: 600; }
:where(.jini-chat-pane .jini-approval-items) { list-style: none; margin-block: 0.5rem; padding: 0; }
:where(.jini-chat-pane .jini-approval-item, .jini-chat-pane .jini-approval-actions) {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jini-chat-approval-card-gap, 0.5rem);
}
:where(.jini-chat-pane .jini-approval-item) { padding-block: 0.5rem; }
:where(.jini-chat-pane .jini-approval-item > div) { flex: 1 1 12rem; min-width: 0; overflow-wrap: anywhere; }
:where(.jini-chat-pane .jini-approval-item + .jini-approval-item) { border-block-start: 1px solid var(--jini-chat-border-soft); }
:where(.jini-chat-pane .jini-approval-receipt) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`;
