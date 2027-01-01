import { defineAdminModule } from '@jini-ai/core/contracts/admin-module';
import { formsApiToken, formsCatalogToken, formsTrashToken, formsEventsToken, formsNavigationToken } from './ports.js';
import { formsMessagesEn } from './messages.en.js';
export const formsModule = defineAdminModule({
  id: 'forms',
  requires: { formsApi: formsApiToken, formsCatalog: formsCatalogToken, formsTrash: formsTrashToken },
  optional: { formsEvents: formsEventsToken, formsNavigation: formsNavigationToken },
  messages: formsMessagesEn,
  pages: {
    list: { path: '/forms', label: 'Forms', permissions: ['admin.forms.manage'], agentReachable: true, nav: { group: 'content', icon: 'forms' }, tabs: {} },
    editor: { path: '/forms/:formId', label: 'Form', permissions: ['admin.forms.manage'], agentReachable: true, tabs: {
      fields: { label: 'Fields', agentReachable: true },
      submissions: { label: 'Submissions', agentReachable: true },
    } },
  },
} as const);

const { editor } = formsModule.pages;
/** Keep hosts without the route free of Email in both the tab strip and agent discovery. */
export const formsEmailModule = defineAdminModule({
  ...formsModule,
  pages: {
    ...formsModule.pages,
    editor: { ...editor, tabs: {
      fields: editor.tabs.fields,
      email: { label: 'Email', agentReachable: true },
      submissions: editor.tabs.submissions,
    } },
  },
} as const);
