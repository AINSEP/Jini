/**
 * The seam between voice and the composer. A host can pass the returned ref directly to a
 * composer exposing an `insertText` handle. For example, ChatPane's existing handle appends onto
 * the draft and belongs to the same host ref as its folder-insertion method.
 *
 * The host owns the joining rule. Jini Chat replaces whitespace-only drafts rather than
 * appending to them, so the ordinary space typed before a hold is discarded on insertion.
 */
import { useCallback, useRef, type RefObject } from "react";

export interface ComposerTextHandle {
  insertText(text: string): void;
}

export interface ComposerVoiceInput<Handle extends ComposerTextHandle = ComposerTextHandle> {
  /** The host composer owns populating and clearing the handle. */
  composerHandle: RefObject<Handle | null>;
  /** Pass to `PushToTalkMicButton.onTranscript`. */
  insertTranscript: (text: string) => void;
}

/**
 * Insertion is a no-op before the composer mounts and after it unmounts. A transcript that
 * resolves when no composer exists has nowhere to go, so dropping it is correct.
 */
export function useComposerVoiceInput<Handle extends ComposerTextHandle = ComposerTextHandle>(): ComposerVoiceInput<Handle> {
  const composerHandle = useRef<Handle | null>(null);
  const insertTranscript = useCallback((text: string) => {
    composerHandle.current?.insertText(text);
  }, []);
  return { composerHandle, insertTranscript };
}
