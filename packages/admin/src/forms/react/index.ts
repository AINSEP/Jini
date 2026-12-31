import { createElement } from 'react';
import type { AdminInstance, AdminModuleUi, ModulePageProps } from '@jini-ai/core/contracts/admin-module';
import type { ComponentType, ReactNode } from 'react';
import { formsModule, formsEmailModule } from '../forms.module.js';
import { FormsPortsContext, FormsOptionsContext, FormsControllerContext } from './hooks/FormsPorts.hooks.js';
import type { FormsReactOptions } from './hooks/FormsPorts.hooks.js';
// The list must mount its bounded API read even when long-lived streams occupy every socket.
// A native dynamic import would queue before that read and leave the loading notice forever.
import { FormsList } from './pages/FormsList.js';
export type { FormsReactOptions, FormsPorts } from './hooks/FormsPorts.hooks.js';
export { FormsPortsContext, FormsOptionsContext, useFormsPorts, FormsControllerContext } from './hooks/FormsPorts.hooks.js';
export { useFormsList } from './hooks/use-forms-list.hooks.js';
export { useFormEditor } from './hooks/use-form-editor.hooks.js';
export type { FormsListProps } from './pages/FormsList.js';
export type { FormEditorProps } from './pages/FormEditor.js';
export type { FieldAttributesDialogProps } from './components/FieldAttributesDialog.js';
export interface FormsModulePageProps extends ModulePageProps { readonly formId?: string; readonly params?: Readonly<Record<string, unknown>>; }
/** The host injects the renderer helpers; this module states the contract and imports no implementation. */
type ModuleUi<Page, Tab> = AdminModuleUi<Page, Tab, ComponentType<{ admin: AdminInstance; children: ReactNode }>>;
/** One scoped module factory; page sections share their draft across route-derived tab changes. */
export function forms<Page, Tab>({ ui }: { ui: ModuleUi<Page, Tab> }, options: FormsReactOptions = {}) {
  const module = options.emailTab ? formsEmailModule : formsModule;
  const views = {
    list: { page: async () => {
      return { default: (_props: ModulePageProps) => createElement(FormsList) };
    }, tabs: {} },
    editor: { page: async () => {
      const [{ FormEditor }, { useWiredFormEditor }] = await Promise.all([import('./pages/FormEditor.js'), import('./hooks/use-form-editor.hooks.js')]);
      return { default: (props: FormsModulePageProps) => {
        const formId = props.formId ?? props.params?.formId;
        if (typeof formId !== 'string' || !formId) throw new Error('Forms editor page requires formId');
        return createElement(FormEditor, { formId, tab: props.requestedTab === 'submissions' || props.requestedTab === 'email' ? props.requestedTab : 'fields', useFormEditorHook: useWiredFormEditor });
      } };
    },
    // The editor owns one persistent draft for both route tabs. Section rendering stays in
    // that page; mounting an independent tab view would split or reset the draft.
    tabs: { fields: async () => ({ default: () => null }), ...(options.emailTab ? { email: async () => ({ default: () => null }) } : {}), submissions: async () => ({ default: () => null }) } },
  };
  const react = ui.bindReact({ module, views }, { context: FormsPortsContext });
  // Options live above lazy pages so a host locale update changes copy without replacing the
  // page/component identity or discarding its working draft. The factory defaults still apply.
  function Provider({ admin, children, options: liveOptions = options }: { admin: AdminInstance; children: ReactNode; options?: FormsReactOptions }) {
    return createElement(react.Provider, { admin, children: createElement(FormsControllerContext.Provider, { value: ui.useController }, createElement(FormsOptionsContext.Provider, { value: { ...liveOptions, emailTab: !!options.emailTab } }, children)) });
  }
  return Object.assign({ ...module }, { react: { ...react, Provider } });
}
