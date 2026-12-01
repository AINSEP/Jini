import { defineAdminModule } from '@jini-ai/core/contracts/admin-module';
import { widgetsApiToken, widgetsEventsToken, widgetsNavigationToken } from './ports.js';
import { widgetsMessagesEn } from './messages.en.js';
/** No client permissions are declared, matching the host panels; servers authorize widgets.*. */
export const widgetsModule = defineAdminModule({
  id: 'widgets',
  requires: { widgetsApi: widgetsApiToken },
  optional: { widgetsEvents: widgetsEventsToken, widgetsNavigation: widgetsNavigationToken },
  messages: widgetsMessagesEn,
  pages: {
    library: { path: '/widgets', label: 'Widgets', agentReachable: true, nav: { group: 'Content' }, tabs: {} },
    // core currently supports one path per page; /new is dispatched to this same editor by the host.
    editor: { path: '/widgets/:widgetId', label: 'Edit widget', agentReachable: true, tabs: {} },
    regions: { path: '/widgets/regions', label: 'Widget Regions', agentReachable: true, tabs: {} },
    region: { path: '/widgets/regions/:regionKey', label: 'Region:', agentReachable: true, tabs: {} },
  },
});
