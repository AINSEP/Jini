import { navigate as defaultNavigate } from "../../shell/lib/router.js";

/** Keep this panel's selected tab in its deep link. */
export function navigateDatabaseTab({ nextTabId }: { nextTabId: string }, { navigate = defaultNavigate }: { navigate?: typeof defaultNavigate } = {}) {
  navigate({ routePath: `/database?tab=${nextTabId}` }, { replace: true });
}
