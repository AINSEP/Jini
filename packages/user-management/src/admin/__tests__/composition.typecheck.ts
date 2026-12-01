import { createAdmin } from '@jini-ai/admin/core/module';
import { members, auth } from '../react/index.js';
import { createMemoryMembersApi, createMemoryAuthApi } from '../adapters/memory.js';
/** Compile-only public composition contracts. Never runs or imports in a test. */
function peopleCompositionContracts() {
  const m = members({}), a = auth({});
  const membersApi = createMemoryMembersApi({ workspaceId: 'w' });
  const authApi = createMemoryAuthApi({ accounts: [] });
  createAdmin({ modules: [m, a], ports: { membersApi, authApi } });
  // @ts-expect-error Authentication and member ports cannot be omitted by a host.
  createAdmin({ modules: [m, a], ports: {} });
}
void peopleCompositionContracts;
