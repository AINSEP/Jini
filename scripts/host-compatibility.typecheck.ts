/** Hosts compiled against the original contracts need no new capabilities. */
import type { PostRow, toRow, updatableColumns } from '../packages/cms/dist/posts/sql/repo.rows.js';
import type { AppTrace } from '../packages/provider-plugins/dist/observability-sqlite-trace/default.js';
import type { UseAssistantChats } from '../packages/chat/dist/react/index.js';
import type { SidecarHandle, SidecarIpcHandle } from '../packages/desktop-host/dist/index.js';
import type { CalendarHostStore, CalendarStore } from '../packages/agent-plugins/calendar/lib/types.js';

type Accepts<Contract, Host extends Contract> = Host;
type ChatHost = Accepts<UseAssistantChats, Omit<UseAssistantChats, 'messageSaveFailures'>>;
type IpcHost = Accepts<SidecarIpcHandle<string>, SidecarHandle &
  Pick<SidecarIpcHandle<string>, 'ready' | 'isRunning' | 'closed'>>;
type CalendarHost = Accepts<CalendarHostStore, CalendarStore &
  Pick<CalendarHostStore, 'delete' | 'restore' | 'purge' | 'importEvents'>>;
type TraceHost = Accepts<AppTrace, Omit<AppTrace, 'importTrace'>>;
type StoredPost = Accepts<PostRow, Omit<PostRow, 'published_at'>>;
type UpdatedPost = Accepts<Parameters<typeof updatableColumns>[0]['row'], Omit<ReturnType<typeof toRow>, 'published_at'>>;
