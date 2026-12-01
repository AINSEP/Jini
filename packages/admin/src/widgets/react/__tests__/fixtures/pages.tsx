import { WidgetsControllerContext } from '../../hooks/WidgetsPorts.hooks.js';
import { useController } from '../../../../core/react/use-controller.js';
import { createElement, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import WidgetsLibraryPage, { type WidgetsLibraryProps } from '../../pages/WidgetsLibrary.js';
import WidgetInstanceEditorPage, { type WidgetInstanceEditorProps } from '../../pages/WidgetInstanceEditor.js';
import WidgetRegionsPage, { type WidgetRegionsProps } from '../../pages/WidgetRegions.js';
import WidgetRegionEditorPage, { type WidgetRegionEditorProps } from '../../pages/WidgetRegionEditor.js';
import { WidgetsPortsContext, WidgetsOptionsContext } from '../../hooks/WidgetsPorts.hooks.js';
import type { WidgetsSlots } from '../../hooks/WidgetsPorts.hooks.js';
import { useApi } from './bridge.js';
import { api } from './api.js';
import { events } from './events.js';
import { defaultConfig, widgetTypes, slugRedirectPath } from './catalog.js';
import { t as translate } from './widgets-i18n.js';
import { widgetInstanceGuard } from './rules.js';
export { widgetInstanceGuard };
export { WidgetsLibraryNotices } from '../../components/WidgetsLibraryNotices.js';
export { WidgetRegionEditorHeaderActions } from '../../components/WidgetRegionEditorHeaderActions.js';
/** Test slots verify callback/translation propagation; the real shared UI's suites stay in the host. */
const ConfigFields: WidgetsSlots['ConfigFields'] = ({ config, onChange, t = key => key, agentHandle }) => (
  <label>{t('Text')}<textarea aria-label={t('Text')} value={typeof config.body === 'string' ? config.body : ''} onChange={e => onChange({ ...config, body: e.target.value })} data-agent-handle={agentHandle ? `${agentHandle}-body` : undefined} /></label>
);
const AddControl: WidgetsSlots['AddControl'] = ({ triggerLabel, onResolved }) => {
  const [open, setOpen] = useState(false), [rows, setRows] = useState<Array<{ id: string; title: string }>>([]), [expanded, setExpanded] = useState(false), [selected, setSelected] = useState('');
  useEffect(() => { if (open) void api.listWidgets({ widgetType: 'text' }).then(r => setRows(r.widgets)); }, [open]);
  return <><button onClick={() => setOpen(true)}>{triggerLabel}</button>{open ? <div role="dialog"><button role="combobox" aria-label="Existing Text widgets" onClick={() => setExpanded(true)}>{selected}</button>{expanded ? rows.map(w => <button key={w.id} role="option" onClick={() => { setSelected(w.id); setExpanded(false); }}>{w.title}</button>) : null}<button onClick={() => { onResolved(selected); setOpen(false); }}>Use this widget</button></div> : null}</>;
};
function Host({ children, locale: explicitLocale }: { children: ReactNode; locale?: string | undefined }) {
  const [locale, setLocale] = useState(explicitLocale ?? 'en');
  useEffect(() => {
    if (explicitLocale) { setLocale(explicitLocale); return; }
    // Locale-loader traffic belongs to this copied host harness, never to the module.
    void fetch('/api/admin/v1/workspaces/workspace-local/settings/effective').then(r => r.json()).then((r: { data?: Array<{ key: string; value: string }> | undefined }) => setLocale(r.data?.find(x => x.key === 'locale')?.value ?? 'en')).catch(() => {});
  }, [explicitLocale]);
  const moduleApi = useApi(api);
  const t = useMemo(() => (key: string) => translate({ locale, key }), [locale]);
  const slots = useMemo<WidgetsSlots>(() => ({ ConfigFields: props => createElement(ConfigFields, { ...props, t }), AddControl }), [t]);
  return <WidgetsControllerContext.Provider value={useController}><WidgetsPortsContext.Provider value={{ widgetsApi: moduleApi, widgetsEvents: events }}><WidgetsOptionsContext.Provider value={{ slots, widgetTypes, defaultConfig, t, locale, slugRedirectPath }}>{children}</WidgetsOptionsContext.Provider></WidgetsPortsContext.Provider></WidgetsControllerContext.Provider>;
}
export function WidgetsLibrary(props: WidgetsLibraryProps = {}) { return <Host><WidgetsLibraryPage {...props} /></Host>; }
export function WidgetRegions(props: WidgetRegionsProps = {}) { return <Host locale="en"><WidgetRegionsPage {...props} /></Host>; }
export function WidgetRegionEditor(props: WidgetRegionEditorProps) { return <Host locale="en"><WidgetRegionEditorPage {...props} /></Host>; }
/** Locale belongs to the fixture host, independently of the injected editor snapshot. */
export function WidgetInstanceEditor({ locale, ...props }: WidgetInstanceEditorProps & { locale?: string | undefined }) {
  return <Host locale={locale}><WidgetInstanceEditorPage {...props} /></Host>;
}
