import type { DurableRunBinding } from "../../react/kit.js";
import { followDurableRun } from "./stream-activity.js";

type FollowInput = Omit<Parameters<typeof followDurableRun>[0], "deps">;

/** Bind one host's run follower and notices to one shared binding map.
 * The map must outlive individual subscriptions so transport reattachments can find the
 * accepted message identity. Separate hosts receive separate maps; activity tracking retains
 * the same gone-read and disposal behavior as the injected follower.
 * @complexity O(1) per subscription, excluding the injected follower's work.
 */
export function bindDurableRunSubscription<Notices>({ notices, deps }: {
  notices: Notices;
  deps: {
    follow: (required: FollowInput & { notices: Notices; bindings: Map<string, DurableRunBinding> }, optional: Record<string, never>) => () => void;
  };
}, _optional: Record<string, never> = {}) {
  const durableRunBindings = new Map<string, DurableRunBinding>();
  return {
    durableRunBindings,
    followDurableRun: (required: FollowInput, optional: Record<string, never> = {}) => followDurableRun({
      ...required,
      deps: { follow: (input, options) => deps.follow({ ...input, notices, bindings: durableRunBindings }, options) },
    }, optional),
  };
}
