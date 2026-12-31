import { useCallback, useEffect, useId, useRef, type KeyboardEvent, type PointerEvent, type ReactElement, type RefObject } from "react";
import { createComposerPreview } from "./composer-preview.js";
import { MicFailureNote } from "./mic-failure-note.js";
import { useMicButtonView, type MicButtonView } from "./mic-button-view.hooks.js";
import { pointerInput, primaryPointerHoldHandlers } from "./primary-pointer-hold.js";
import type { HoldActions } from "./push-to-talk-session.js";
import { usePushToTalk, type PushToTalkController, type UsePushToTalkOptions } from "./use-push-to-talk.hooks.js";
import { findComposerTextarea, useSpaceHoldToTalk, type SpaceHoldBindings } from "./use-space-hold-to-talk.hooks.js";
import type { VoiceUnavailabilityOptions } from "./voice-unavailability.js";

/**
 * A composer leading accessory. A pointer hold or a hold of Space in the owning
 * textarea uses the same controller. Hosts import `@jini-ai/voice/react/styles.css` explicitly.
 */
type TranslateVoiceCopy = (text: string) => string;
const identity: TranslateVoiceCopy = (text) => text;

function useIdentityTranslation(): TranslateVoiceCopy {
  return identity;
}

export interface PushToTalkMicButtonProps extends UsePushToTalkOptions, VoiceUnavailabilityOptions, SpaceHoldBindings {
  /** An optional host notice, independent of actual availability and recording state. */
  notice?: string;
  /**
   * The host's own `usePushToTalk` result, so the button, the Space hold and the host's controls
   * share one recording. The host owns it: the button never disposes of it. With it, `source`,
   * `onTranscript`, `startTimeoutMs` and `onHoldTiming` here are not used; they were given to the
   * host's hook, as is `createPreview` for live words.
   */
  controller?: PushToTalkController | undefined;
  /** Keep a primary pointer hold until release, even outside the button. Off: leaving releases it. */
  keepHoldOutside?: boolean;
  useTHook?: () => TranslateVoiceCopy;
  usePushToTalkHook?: typeof usePushToTalk;
  useMicButtonViewHook?: typeof useMicButtonView;
  useSpaceHoldToTalkHook?: typeof useSpaceHoldToTalk;
  useKeyboardHoldHook?: typeof useKeyboardHold;
}

function MicIcon(): ReactElement {
  return (
    <span className="jini-push-to-talk__icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
        <rect x="9" y="2" width="6" height="12" rx="3" />
        <path d="M5 10a7 7 0 0 0 14 0" />
        <line x1="12" y1="19" x2="12" y2="22" />
      </svg>
    </span>
  );
}

function MicStatus({ view, label }: { view: MicButtonView; label: string }): ReactElement {
  return (
    <>
      {view.isRecording ? <span className="jini-push-to-talk__dot" aria-hidden="true" /> : null}
      <span className="jini-push-to-talk__sr-status" role="status" aria-live={view.ariaLive}>{label}</span>
    </>
  );
}

function micTooltip(label: string, notice: string | undefined, failed: boolean): string {
  return failed ? label : notice ?? label;
}

function micNotice({ notice, id, t }: { notice: string | undefined; id: string; t: TranslateVoiceCopy }) {
  if (notice === undefined) return { text: undefined, describedBy: undefined, element: null };
  const text = t(notice);
  // The optional notice is separately announced on focus; it must not replace the actual state.
  return { text, describedBy: id, element: <span id={id} className="jini-push-to-talk__notice">{text}</span> };
}

function pointerBindings(actions: HoldActions, keepHoldOutside = false) {
  if (keepHoldOutside) return primaryPointerHoldHandlers(actions);
  const release = (event: PointerEvent<Element>) => {
    if (event.isPrimary !== false) actions.endHold(pointerInput(event));
  };
  return {
    onPointerDown: (event: PointerEvent<Element>) => {
      if (event.isPrimary !== false && (event.button ?? 0) === 0) actions.startHold(pointerInput(event));
    },
    onPointerUp: release,
    onPointerLeave: release,
    onPointerCancel: (event: PointerEvent<Element>) => {
      if (event.isPrimary !== false) actions.cancelHold(pointerInput(event));
    },
  };
}

const KEYBOARD_HOLD = { trigger: "mic-button-keyboard" };

function isUnmodifiedKey(event: KeyboardEvent<HTMLButtonElement>): boolean {
  if (event.nativeEvent.isComposing) return false;
  return !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

function useKeyboardHold({ buttonRef, enabled, startHold, endHold, cancelHold }: HoldActions & {
  buttonRef: RefObject<HTMLButtonElement | null>;
  enabled: boolean;
}) {
  const heldKey = useRef<string | null>(null);
  const cancel = useCallback(() => {
    // A focus change interrupts the gesture without the key release that submits it.
    if (heldKey.current === null) return;
    heldKey.current = null;
    cancelHold(KEYBOARD_HOLD);
  }, [cancelHold]);

  useEffect(() => {
    // A disabled button holds nothing, so it must leave no cleanup behind: React can run that cleanup
    // after the enabled button has already taken a key, which would cancel the new hold.
    if (!enabled) return undefined;
    // Switching windows can lose the keyup without moving focus within the document.
    const view = buttonRef.current?.ownerDocument.defaultView;
    view?.addEventListener("blur", cancel);
    return () => {
      view?.removeEventListener("blur", cancel);
      cancel();
    };
  }, [buttonRef, enabled, cancel]);

  return {
    onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
      if (event.key !== " " && event.key !== "Enter") return;
      if (!isUnmodifiedKey(event)) return;
      event.preventDefault();
      if (event.repeat || heldKey.current !== null) return;
      if (startHold(KEYBOARD_HOLD)) heldKey.current = event.key;
    },
    onKeyUp(event: KeyboardEvent<HTMLButtonElement>) {
      if (event.key !== heldKey.current) return;
      event.preventDefault();
      heldKey.current = null;
      endHold(KEYBOARD_HOLD);
    },
    onBlur: cancel,
  };
}

function failureText({ reason, t }: { reason: string | undefined; t: (key: string) => string }): string | undefined {
  return reason === undefined ? undefined : t(reason);
}

export function PushToTalkMicButton({
  source, onTranscript, startTimeoutMs, onHoldTiming, controller, notice, keepHoldOutside, appName, describeUnavailable, resolveTextarea, holdMs,
  useTHook = useIdentityTranslation,
  usePushToTalkHook = usePushToTalk,
  useMicButtonViewHook = useMicButtonView,
  useSpaceHoldToTalkHook = useSpaceHoldToTalk,
  useKeyboardHoldHook = useKeyboardHold,
}: PushToTalkMicButtonProps): ReactElement | null {
  const t = useTHook();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const noticeId = useId();
  // Hooks cannot be skipped, so beside a host's controller the button's own one has no source.
  const own = usePushToTalkHook({ source: controller ? null : source, onTranscript, startTimeoutMs, onHoldTiming }, {
    appName,
    describeUnavailable,
    createPreview: () => createComposerPreview(() => (resolveTextarea ?? findComposerTextarea)({ anchor: buttonRef.current })),
  });
  const { available, unavailableReason, indicator, micFailure, failureReason, startHold, endHold, cancelHold } = controller ?? own;
  const view = useMicButtonViewHook({ available, indicator, unavailableReason });
  useSpaceHoldToTalkHook(
    { anchorRef: buttonRef, enabled: available === true, onEngage: startHold, onRelease: endHold, onCancel: cancelHold },
    { resolveTextarea, holdMs },
  );

  const keyboard = useKeyboardHoldHook({ buttonRef, enabled: available === true, startHold, endHold, cancelHold });
  if (view === null) return null;

  const label = t(view.label);
  const hostNotice = micNotice({ notice, id: noticeId, t });
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={view.className}
        disabled={view.disabled}
        aria-pressed={view.isRecording}
        aria-label={label}
        aria-describedby={hostNotice.describedBy}
        title={micTooltip(label, hostNotice.text, micFailure !== undefined)}
        {...keyboard}
        {...pointerBindings({ startHold, endHold, cancelHold }, keepHoldOutside)}
      >
        <MicIcon />
        <MicStatus view={view} label={label} />
        {hostNotice.element}
      </button>
      <MicFailureNote
        reason={failureText({ reason: failureReason, t })}
        anchorRef={buttonRef}
        findTextarea={resolveTextarea ?? findComposerTextarea}
      />
    </>
  );
}
