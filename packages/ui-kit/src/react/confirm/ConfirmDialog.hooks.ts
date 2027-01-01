import { createConsoleLogger } from '@jini-ai/core/primitives';
import { createElement, isValidElement, useEffect, useId, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { KitAttrs, AgentSpec, AgentAttrsPort } from '../../attrs.js';
import { consequenceWords, createConfirmController, planConfirm, type ConfirmConsequences } from '../../confirm.js';
import { useKit, useOverlayContainer } from '../Kit.hooks.js';
import { isDevelopment } from '../context.js';
import { nativeKit } from '../native/index.js';
import { inspectConfirm } from './guard.js';
import type { ConfirmController, ConfirmDialogProps, KitContextValue } from '../types.js';
import { useControlAttrs } from '../agent-attrs.hooks.js';
function actionHandle({ spec }: { spec: AgentSpec | undefined }): string | false { return spec?.handle ?? false; }
function reactConfirmationPlan({ props, attrs, cancelLabel, pending, consequences }: { props: ConfirmDialogProps; attrs: KitAttrs; cancelLabel: string; pending: boolean; consequences: ConfirmConsequences | undefined }) {
  const handle = attrs['data-agent-element'];
  return planConfirm({ ...props, agentHandle: typeof handle === 'string' ? handle : false, cancelLabel, pending }, consequences ? { consequences } : {});
}
/** The words a body shows, read from its elements. A component that writes its own text reads as
 * empty, so its consequence line stays on screen. */
function bodyText({ node }: { node: ReactNode }): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(child => bodyText({ node: child as ReactNode })).join(' ');
  return isValidElement<{ children?: ReactNode }>(node) ? bodyText({ node: node.props.children }) : '';
}
/** Off screen but still read, and still the confirm action's description. Inline, so that it holds in
 * a view that loads none of the kit's stylesheets. */
const offScreen: CSSProperties = { position: 'absolute', width: 1, height: 1, margin: -1, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' };
function consequenceLineAttrs({ id, body, consequence }: { id: string; body: ReactNode; consequence: string | undefined }): NonNullable<ConfirmController['consequenceAttrs']> & { 'data-jini-part': string } {
  const said = consequence !== undefined && consequenceWords({ text: bodyText({ node: body }) }).includes(consequenceWords({ text: consequence }));
  return { id, 'data-jini-part': 'confirm.consequence', ...(said ? { style: offScreen } : {}) };
}
function confirmationFrameAttrs({ props, attrs }: { props: ConfirmDialogProps; attrs: KitAttrs }) {
  return props.agentHandle === false || props.attrs?.['data-agent-private'] !== undefined ? attrs : props.attrs;
}
function actionMetadata({ spec, agent, page }: { spec: AgentSpec | undefined; agent: AgentAttrsPort | undefined; page: KitAttrs['data-agent-page'] }): KitAttrs {
  if (!spec) return {};
  const attrs = agent ? agent({ handle: spec.handle }, { role: spec.role, label: spec.label }) : {};
  return { ...attrs, ...(page === undefined ? {} : { 'data-agent-page': page }) };
}
function actionLabel({ label, spec, fallback, explicit }: { label: string | undefined; spec: AgentSpec | undefined; fallback: string; explicit: boolean }) {
  if (label !== undefined) return label;
  if (!explicit) return fallback;
  return spec?.label ?? fallback;
}
function cancelAccessibleName({ context, cancelLabel }: { context: KitContextValue; cancelLabel: string }) {
  return context.confirmLabels?.cancelAccessibleName?.({ cancelLabel }) ?? `${cancelLabel} — no action taken`;
}
function failureNotice({ context, errorLabel }: { context: KitContextValue; errorLabel: ConfirmDialogProps['errorLabel'] }) {
  return createElement('p', { className: 'jini-notice jini-notice-error', role: 'alert' },
    errorLabel ?? context.confirmLabels?.error ?? 'The action failed. Please try again.');
}
/** Shared confirmation policy and execution; adapters may supply their existing agent-attribute port.
 * @example useConfirmController({ open, title, confirmLabel, onConfirm, onCancel }, { agent: agentAttrs })
 */
export function useConfirmController(required: ConfirmDialogProps, optional: { agent?: AgentAttrsPort } = {}): ConfirmController {
  const baseAttrs = useControlAttrs(required, { part: 'confirm', enabled: required.agentMayConfirm !== false });
  const context = useKit({}), titleId = useId(), frameId = useId(), consequenceId = useId(), cancelRef = useRef<HTMLButtonElement>(null);
  const boundaryRef = useRef<HTMLSpanElement>(null), latest = useRef(required), mounted = useRef(false);
  const [executing, setExecuting] = useState(false), [error, setError] = useState(false);
  latest.current = required;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const model = useMemo(() => createConfirmController({ read: () => latest.current,
    onCancel: () => latest.current.onCancel({}), onConfirm: () => latest.current.onConfirm({}) }), []);
  const pending = !!required.pending || executing;
  const plan = reactConfirmationPlan({ props: required, attrs: baseAttrs, cancelLabel: required.cancelLabel ?? context.cancelLabel, pending, consequences: context.confirmLabels?.consequences });
  const actionState = pending ? 'pending' : 'ready';
  function actionAttrs(input: { part: string; spec: AgentSpec | undefined; label: string | undefined; fallbackLabel: string }, _optional: Record<string, never> = {}): KitAttrs {
    const { part, spec } = input;
    const label = actionLabel({ label: input.label, spec, fallback: input.fallbackLabel, explicit: typeof required.agentHandle === 'string' });
    const agent = optional.agent ?? context.agent;
    const attrs = actionMetadata({ spec, agent, page: baseAttrs['data-agent-page'] });
    return Object.freeze({ ...attrs, 'data-jini-part': part, 'aria-label': label,
      ...(required.actionAccessibleNames && plan.consequence ? { 'aria-describedby': consequenceId } : {}),
      'aria-busy': pending, 'data-jini-state': actionState });
  }
  async function onPress() {
    if (model.isExecuting({}) || !latest.current.open || latest.current.pending) return;
    setExecuting(true); setError(false);
    try { await model.confirm({ actor: 'human' }); }
    catch { if (mounted.current) setError(true); }
    finally { if (mounted.current) setExecuting(false); }
  }
  return { className: required.className, open: required.open, pending, title: required.title, body: required.body, consequence: plan.consequenceSentence,
    error: error ? failureNotice({ context, errorLabel: required.errorLabel }) : null,
    frameAttrs: Object.freeze({ ...confirmationFrameAttrs({ props: required, attrs: baseAttrs }), id: frameId, 'data-jini-part': 'confirm.dialog', role: 'alertdialog' as const,
      'aria-labelledby': titleId, 'aria-modal': true, 'aria-busy': pending }),
    titleAttrs: { id: titleId, 'data-jini-part': 'confirm.title' } as ConfirmController['titleAttrs'],
    consequenceAttrs: consequenceLineAttrs({ id: consequenceId, body: required.body, consequence: plan.consequence }),
    cancel: Object.freeze({ agentHandle: actionHandle({ spec: plan.cancel }), attrs: actionAttrs({ part: 'confirm.cancel', spec: plan.cancel, label: required.actionAccessibleNames?.cancel, fallbackLabel: cancelAccessibleName({ context, cancelLabel: plan.cancelLabel }) }),
      ref: cancelRef, disabled: pending, variant: 'secondary' as const, children: plan.cancelLabel,
      onPress: () => { model.requestDismiss({ reason: 'cancel-button' }); } }),
    confirm: Object.freeze({ agentHandle: actionHandle({ spec: plan.confirm }), attrs: actionAttrs({ part: 'confirm.confirm', spec: plan.confirm, label: required.actionAccessibleNames?.confirm, fallbackLabel: plan.confirmLabel }), disabled: pending, pending,
      variant: plan.confirmVariant, children: required.confirmLabel, onPress }),
    boundaryRef, overlayContainer: useOverlayContainer({}), agentMayConfirm: required.agentMayConfirm !== false,
    requestDismiss: model.requestDismiss,
    focusInitial(_required: Record<string, never>, _optional: Record<string, never> = {}) { cancelRef.current?.focus(); },
  };
}
export function useConfirmFacade(required: ConfirmDialogProps, _optional: Record<string, never> = {}) {
  const c = useConfirmController(required), context = useKit({}), [, refresh] = useState(0);
  const initial = useRef(true), opener = useRef<Element | null>(null);
  const failed = context.guard !== 'off' && context.kit.failed.has('ConfirmDialog');
  const Component = failed ? nativeKit.ConfirmDialog : context.kit.components.ConfirmDialog;
  // Insertion effects precede every child's layout effects (including showModal's focus move).
  // Capturing in a parent layout effect instead captures Cancel and restores focus into a closed dialog.
  useInsertionEffect(() => { if (c.open) opener.current = document.activeElement; }, [c.open]);
  useLayoutEffect(() => {
    if (!c.open) {
      initial.current = true;
      // React restores selection between cleanup and layout setup; restore the trigger after that step.
      if (opener.current instanceof HTMLElement && opener.current.isConnected) opener.current.focus();
      opener.current = null;
      return undefined;
    }
    c.focusInitial({});
    return () => { if (opener.current instanceof HTMLElement && opener.current.isConnected) opener.current.focus(); };
  }, [c.open, Component]);
  useEffect(() => {
    if (!c.open || failed || context.guard === 'off' || !isDevelopment({})) return undefined;
    if (!context.kit.overrides.includes('ConfirmDialog') && !context.kit.overrides.includes('Button')) return undefined;
    // After the committed view's effects, including library portal/focus synchronization.
    const timer = setTimeout(() => {
      const reasons = inspectConfirm({ controller: c, checkFocus: initial.current });
      initial.current = false;
      if (!reasons.length) return;
      if (!context.kit.violations.some(v => v.component === 'ConfirmDialog' && v.reasons.join() === reasons.join())) {
        context.kit.violations.push({ component: 'ConfirmDialog', reasons });
        const logger = context.report ?? createConsoleLogger({ prefix: '@jini-ai/ui-kit' });
        logger.error({ message: 'ConfirmDialog conformance violation.' }, { meta: { reasons } });
      }
      if (context.guard === 'fallback') { context.kit.failed.add('ConfirmDialog'); refresh(value => value + 1); }
    }, 0);
    return () => clearTimeout(timer);
  }, [c.open, c.pending, c.agentMayConfirm, c.consequence, Component, context, failed]);
  return { Component, controller: failed ? { ...c, nativeActions: true } : c };
}
