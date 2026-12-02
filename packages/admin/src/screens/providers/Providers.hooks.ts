import { navigate } from "../../shell/lib/router.js";

/** Keep this panel's selected tab in a host-supplied deep link. */
export function navigateProvidersTab({ nextTabId, routePath }: { nextTabId: string; routePath: string }, _options = {}) {
  navigate({ routePath: `${routePath}?tab=${nextTabId}` }, { replace: true });
}
