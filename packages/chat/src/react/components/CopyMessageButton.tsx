/** Shared clipboard control for chat messages, code fences and folder chips. */
import { useT } from '../hooks/context.js';
import { useCopyToClipboard } from '../hooks/useCopyToClipboard.js';
import { Icon } from './Icon.js';
import { agentHandleProps } from '@jini-ai/core/agent-handles';

interface CopyMessageButtonProps {
  /** Inherited control identity; ordinary message-copy buttons remain opt-in. */
  agentHandle?: string | false | undefined;
  /** The raw markdown source to place on the clipboard — never rendered/flattened text. */
  text: string;
  /** Accessible name while idle; swaps to a "Copied" label once the copy lands. */
  label: string;
  variant?: 'message' | 'code';
  /** Optional hover tooltip; icon-only buttons outside a message action row have no other visible label. */
  title?: string | undefined;
  useTHook?: typeof useT;
  useCopyToClipboardHook?: typeof useCopyToClipboard;
}

function copyButtonLabel({ t, copied, code, label }: { t: ReturnType<typeof useT>; copied: boolean; code: boolean; label: string }): string {
  if (copied) return t('Copied');
  return code ? t('Copy code') : label;
}

function copyButtonTitle({ t, copied, title }: { t: ReturnType<typeof useT>; copied: boolean; title: string | undefined }): string | undefined {
  return title && (copied ? t('Copied') : title);
}

/**
 * Quiet, icon-only copy affordance shared by the user- and assistant-message
 * action rows. Delegates the actual clipboard write (and its
 * secure-context fallback) to `useCopyToClipboard`; this component only owns
 * the icon swap and the accessible announcement of the transient state.
 * @param props.text - Exact string to copy, verbatim.
 * @param props.label - Idle accessible name (translated by the control for code fences).
 * @param props.title - Optional hover tooltip (already translated); swaps to "Copied" like the label.
 * @complexity O(1) — one child hook call, no branching beyond the copied-state read.
 */
export function CopyMessageButton({ agentHandle, text, label, title, variant = 'message', useTHook = useT, useCopyToClipboardHook = useCopyToClipboard }: CopyMessageButtonProps) {
  const t = useTHook();
  const { copied, copy } = useCopyToClipboardHook();
  const code = variant === 'code';
  return (
    <>
      <button
        {...agentHandleProps({}, { base: agentHandle || undefined, role: 'button', label })}
        type="button"
        className={code ? 'jini-md-code-copy' : 'jini-message-action-btn'}
        aria-label={copyButtonLabel({ t, copied, code, label })}
        title={copyButtonTitle({ t, copied, title })}
        onClick={() => {
          void copy(text);
        }}
      >
        <Icon name={copied ? 'check' : 'copy'} />
      </button>
      {/* Visually hidden, not decorative: the icon swap above says nothing to a screen reader on
          its own, so this polite live region announces the same transient state in words. */}
      <span className={code ? 'jini-md-code-copy-status' : 'jini-message-copy-status'} aria-live="polite">
        {copied ? t('Copied to clipboard') : ''}
      </span>
    </>
  );
}
