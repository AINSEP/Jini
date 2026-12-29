import { contentRefreshApplies, subscribeToContentRefresh } from "../../../shell/lib/content-refresh-bus.js";
import type { FormsEventsPort } from "../../ports.js";

export const formsContentEvents: FormsEventsPort = {
  subscribe({ onRefresh }) {
    return subscribeToContentRefresh({
      listener: scope => {
        if (contentRefreshApplies({ scope, resource: "forms" })) onRefresh();
      },
    });
  },
};
