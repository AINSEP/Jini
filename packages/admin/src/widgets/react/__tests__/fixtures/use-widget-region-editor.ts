import { useWidgetRegionEditor as useModule } from '../../hooks/use-widget-region-editor.hooks.js';
import { useApi, useTranslation } from './bridge.js';
import type { WidgetRegionsPort } from './legacy-ports.js';
import type { WidgetsTranslate } from '../../../models.js';
export type { WidgetRegionEditorController } from '../../hooks/use-widget-region-editor.hooks.js';
export function useWidgetRegionEditor(regionKey: string, { port, locale, t }: { port: WidgetRegionsPort; locale: string; t: WidgetsTranslate }) { return useModule({ regionKey, api: useApi(port) }, { t: useTranslation(locale, t) }); }
