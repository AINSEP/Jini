import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import type { AdminKitHooks, AgentAttrsPort, KitConfirmDialogProps } from './kit.js';
import { useFocusTrap } from './kit-focus-trap.js';

const defaultConsequences = {
  default: '',
  warning: 'changes access, but is reversible',
  danger: 'cannot be undone',
};

function explicitConfirmHandle(props: KitConfirmDialogProps): string | undefined {
  if (props.agentHandle === false || props.attrs?.['data-agent-private'] !== undefined) return undefined;
  const handle = props.attrs?.['data-agent-element'] ?? props.agentHandle;
  return typeof handle === 'string' ? handle : undefined;
}

function confirmActionAttrs(required: KitConfirmDialogProps, input: {
  agent: AgentAttrsPort | undefined; action: 'cancel' | 'confirm'; label: string; accessibleName: string; pending: boolean;
}) {
  const { action, agent, label, accessibleName, pending } = input;
  const handle = action === 'confirm' && required.agentMayConfirm === false ? undefined : explicitConfirmHandle(required);
  const publish = agent && handle !== undefined;
  const metadata = publish ? agent({ handle: `${handle}-${action}` }, { role: 'button', label }) : {};
  const page = publish ? required.attrs?.['data-agent-page'] : undefined;
  return {
    ...metadata,
    ...(page === undefined ? {} : { 'data-agent-page': page }),
    'data-jini-part': `confirm.${action}`,
    'aria-label': accessibleName,
    'aria-busy': pending,
    'data-jini-state': pending ? 'pending' : 'ready',
  };
}

function confirmActions(required: KitConfirmDialogProps, agent: AgentAttrsPort | undefined, pending: boolean) {
  const cancelLabel = required.cancelLabel ?? 'Cancel';
  const consequence = required.consequence?.trim() || defaultConsequences[required.tone ?? 'default'];
  const cancelDescription = `${cancelLabel} — leaves "${required.title}" unconfirmed; no action taken`;
  const confirmDescription = `${required.confirmLabel} — ${required.title}${consequence ? `; ${consequence}` : ''}`;
  return {
    cancel: confirmActionAttrs(required, {
      agent, action: 'cancel', pending, label: cancelDescription,
      accessibleName: required.actionAccessibleNames?.cancel ?? `${cancelLabel} — no action taken`,
    }),
    confirm: confirmActionAttrs(required, {
      agent, action: 'confirm', pending, label: confirmDescription,
      accessibleName: required.actionAccessibleNames?.confirm ?? confirmDescription,
    }),
  };
}

function useConfirmController(required: KitConfirmDialogProps, { agent }: { agent?: AgentAttrsPort } = {}): ReturnType<AdminKitHooks['useConfirmController']> {
  const latest = useRef(required);
  const executing = useRef(false);
  const mounted = useRef(false);
  const [pendingAction, setPendingAction] = useState(false);
  const [failed, setFailed] = useState(false);
  latest.current = required;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function canAct() {
    return latest.current.open && !latest.current.pending && !executing.current;
  }

  function requestDismiss() {
    if (!canAct()) return false;
    latest.current.onCancel({});
    return true;
  }

  async function confirm() {
    if (!canAct()) return;
    // Claim the action before React commits the pending state, including for synchronous handlers.
    executing.current = true;
    setPendingAction(true);
    setFailed(false);
    try {
      await latest.current.onConfirm({});
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      executing.current = false;
      if (mounted.current) setPendingAction(false);
    }
  }

  const pending = Boolean(required.pending) || pendingAction;
  const attrs = confirmActions(required, agent, pending);
  return {
    pending,
    error: failed ? <p role="alert">{required.errorLabel ?? 'The action failed. Please try again.'}</p> : null,
    cancel: { attrs: attrs.cancel, onPress: requestDismiss },
    confirm: { attrs: attrs.confirm, onPress: confirm },
    requestDismiss,
  };
}

function isBackdropClick(event: MouseEvent<HTMLDialogElement>): boolean {
  if (event.target !== event.currentTarget) return false;
  const { clientX: x, clientY: y } = event;
  if (x === 0 && y === 0) return true;
  const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
  return x < left || x > right || y < top || y > bottom;
}

const useNativeDialog: AdminKitHooks['useNativeDialog'] = (required, optional = {}) => {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const titleId = useId();
  useImperativeHandle(required.ref, () => ref.current!, []);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return undefined;
    function restoreOpener() {
      const HTMLElement = dialog?.ownerDocument.defaultView?.HTMLElement;
      const previous = opener.current;
      if (HTMLElement && previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    }
    if (!required.open) {
      // React may restore its own selection between effect cleanup and setup.
      restoreOpener();
      return undefined;
    }
    opener.current = (optional.document ?? dialog.ownerDocument).activeElement;
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    if (optional.initialFocus) optional.initialFocus();
    else (dialog.querySelector<HTMLElement>('[data-jini-autofocus]')
      ?? dialog.querySelector<HTMLElement>('[data-jini-part="kit.dialog-close"]')
      ?? dialog).focus({ preventScroll: true });
    dialog.scrollTop = 0;

    return () => {
      if (typeof dialog.close === 'function') {
        if (dialog.open) dialog.close();
      } else {
        dialog.removeAttribute('open');
      }
      restoreOpener();
    };
    // Content updates must preserve the opener captured for this open cycle.
  }, [required.open]);

  return {
    titleId,
    props: {
      ref,
      onCancel: event => {
        event.preventDefault();
        if (!required.pending) required.onClose({});
      },
      onClick: event => {
        if (!required.pending && isBackdropClick(event)) required.onClose({});
      },
    },
  };
};

export const defaultAdminKitHooks = {
  useConfirmController,
  useNativeDialog,
  useFocusTrap,
} satisfies Partial<AdminKitHooks>;
