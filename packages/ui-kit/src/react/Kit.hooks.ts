import { useSyncExternalStore } from 'react';
import type { ToastProps } from './types.js';
import { createToastService } from '../toast.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';
import { useKitContext } from './context.js';
import { createKit } from './kit.js';
import { assertKitContract, KitConfigError } from '../needs.js';
import { kitSpec, type ImplementedComponentName } from '../kit-contract.js';
import type { KitContextValue, KitProviderProps, ReactKitProps } from './types.js';
import { useControlAttrs } from './agent-attrs.hooks.js';
/** Keep fallback guard failures local to this mounted consumer, like provider-owned kits. */
export function useKit(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): KitContextValue {
  const context = useKitContext({});
  const fallback = useRef<KitContextValue | undefined>(undefined);
  if (context) return context;
  fallback.current ??= { kit: createKit({}), toast: undefined, agent: undefined, overlayContainer: null, cancelLabel: 'Cancel', guard: 'fallback' };
  return fallback.current;
}
export function useKitProvider(required: KitProviderProps, _optional: Record<string, never> = {}) {
  const fallback = useMemo(() => createKit({}), []);
  const kit = required.kit ?? fallback;
  for (const requirement of required.needs ?? []) {
    assertKitContract({ contract: requirement.contract });
    const missing = requirement.components.filter(name => kitSpec[name]?.status !== 'implemented');
    if (missing.length) throw new KitConfigError({ issues: missing.map(name => `${requirement.id}: ${name} is not implemented`) });
  }
  const overlayContainer = useOverlayRoot({ supplied: required.overlayContainer });
  const toast = useMemo(() => required.toast ?? createToastService({}), [required.toast]);
  const activeServices = useRef(new Set<typeof toast>());
  useEffect(() => {
    activeServices.current.add(toast);
    return () => {
      activeServices.current.delete(toast);
      // StrictMode immediately replays effects using the same instance. Defer owned-service disposal
      // by one microtask so the replay can reclaim it; replaced or unmounted instances still dispose.
      queueMicrotask(() => { if (!required.toast && !activeServices.current.has(toast)) toast.dispose({}); });
    };
  }, [toast, required.toast]);
  return useMemo<KitContextValue>(() => ({ kit, overlayContainer, toast, agent: required.agent, report: required.report,
    cancelLabel: required.cancelLabel ?? 'Cancel', confirmLabels: required.confirmLabels, guard: required.guard ?? kit.guard }),
  [kit, overlayContainer, toast, required.agent, required.cancelLabel, required.confirmLabels, required.guard, required.report]);
}
function useOverlayRoot(required: { supplied: HTMLElement | null | undefined }) {
  const [root, setRoot] = useState<HTMLElement | null>(required.supplied ?? null);
  useEffect(() => {
    if (required.supplied) { setRoot(required.supplied); return undefined; }
    const element = document.createElement('div'); element.dataset.jiniPart = 'kit.overlay'; document.body.appendChild(element);
    setRoot(element);
    return () => { element.remove(); };
  }, [required.supplied]);
  return required.supplied ?? root;
}
export function useOverlayContainer(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
  return useKit({}).overlayContainer ?? (typeof document === 'undefined' ? null : document.body);
}
export function renderOverlay(required: { children: ReactNode; container: HTMLElement | null }, _optional: Record<string, never> = {}) {
  return required.container ? createPortal(required.children, required.container) : required.children;
}
export function useKitComponent<K extends ImplementedComponentName>(required: { name: K }, _optional: Record<string, never> = {}) {
  const context = useKit({});
  return context.kit.components[required.name];
}
const facadeRoles: ReadonlyMap<string, 'button' | 'field' | 'select'> = new Map([
  ['Button', 'button'], ['IconButton', 'button'], ['TextField', 'field'], ['TextArea', 'field'],
  ['Select', 'field'],
]);
export function useFacade<K extends Exclude<ImplementedComponentName, 'ConfirmDialog'>>(required: { name: K; props: ReactKitProps[K] }, _optional: Record<string, never> = {}) {
  const context = useKit({});
  const Component = context.kit.components[required.name];
  const part = required.name === 'Tabs' ? 'kit.tab' : kitSpec[required.name].parts[0];
  const role = facadeRoles.get(required.name);
  const attrs = { 'data-jini-part': part, ...useControlAttrs(required.props, { part: required.name.toLowerCase(), role,
    enabled: role !== undefined || ['Menu', 'Checkbox', 'Switch'].includes(required.name),
    secret: required.name === 'TextField' && 'type' in required.props && required.props.type === 'password',
    label: 'label' in required.props ? required.props.label : undefined }) };
  return { Component, props: { ...required.props, attrs },
    container: context.overlayContainer ?? (typeof document === 'undefined' ? null : document.body) };
}
export function useToast(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
  const service = useKit({}).toast;
  if (!service) throw new KitConfigError({ issues: ['useToast requires a KitProvider or an injected toast service'] });
  return service;
}
/** Observe toast messages and disposal-owned service state; ToastRegion owns element creation. */
export function useToastRegion(required: { service?: ReturnType<typeof createToastService>; attrs?: ToastProps['attrs'] }, _optional: Record<string, never> = {}) {
  const context = useKit({});
  const service = required.service ?? context.toast;
  if (!service) throw new KitConfigError({ issues: ['ToastRegion requires a KitProvider or a service'] });
  const messages = useSyncExternalStore(listener => service.subscribe({ listener }), () => service.snapshot({}), () => service.snapshot({}));
  return { container: useOverlayContainer({}), attrs: { 'data-jini-part': 'kit.toast-region', ...required.attrs }, messages, service };
}
