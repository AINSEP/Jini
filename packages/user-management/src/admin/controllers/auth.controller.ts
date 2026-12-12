import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { AdminApiError } from '@jini-ai/core/admin-runtime';
import { PeopleApiError } from '../ports.js';
import type { AuthApiPort } from '../ports.js';
import type { AdminAccount, AuthState } from '../models.js';
import { createControllerStore } from '@jini-ai/core/admin-runtime';
/** The host owns session cookies and shell switching; the form owns only credentials and errors. */
export function createAuthController({ api, onLogin }: { api: AuthApiPort; onLogin: (required: { user: AdminAccount }, optional?: Record<string, never>) => void }, { initialUsername = 'admin', reporter }: { initialUsername?: string; reporter?: Pick<ErrorReporter, 'record'> } = {}) {
  const stateStore = createControllerStore<AuthState>({ initial: { username: initialUsername, password: '', error: null, busy: false } });
  const store = { ...stateStore, active: (_required: Record<string, never> = {}) => !stateStore.signal.aborted, call: { signal: stateStore.signal } };
  const set = (patch: Partial<AuthState>) => store.set({ patch });
  return {
    getSnapshot: store.getSnapshot, subscribe: store.subscribe,
    dispose(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) { set({ password: '' }); store.dispose({}); },
    setDraft({ patch }: { patch: Pick<Partial<AuthState>, 'username' | 'password'> }, _optional: Record<string, never> = {}) { set(patch); },
    async submit(_required: Record<string, never>, _optional: Record<string, never> = {}) {
      const s = store.getSnapshot({}); if (!store.active({}) || s.busy) return false;
      set({ busy: true, error: null });
      // One return after the try statement, so no unreachable continuation follows the catch.
      let loggedIn = false;
      try {
        const { user } = await api.login({ username: s.username, password: s.password }, store.call);
        if (store.active({})) { set({ password: '' }); onLogin({ user }); loggedIn = true; }
      } catch (error) { set({ error: signInFailure({ error }, { reporter }) }); }
      finally { set({ busy: false }); }
      return loggedIn;
    },
  };
}
export type AuthController = ReturnType<typeof createAuthController>;

function signInFailure({ error }: { error: unknown }, { reporter }: { reporter?: Pick<ErrorReporter, 'record'> | undefined } = {}): string {
  if (error instanceof PeopleApiError && (error.status === undefined || error.status < 500)) return error.message || 'login failed';
  const badCredentials = error instanceof AdminApiError && error.status === 401;
  const message = badCredentials ? 'The username or password is incorrect. Check your credentials and try again.'
    : 'Could not sign in. Check your connection and try again.';
  return recordFailureCopy({ error, message, step: 'Sign in to the admin', operation: 'admin.sign-in' }, { reporter });
}
