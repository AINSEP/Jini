import { createToolRegistry } from "@jini-ai/core";
import { createToolExecutor } from "@jini-ai/daemon";
import { expect, test } from "vitest";
import { createDeployPublishToolRegistration, DEPLOY_PUBLISH_TOOL_ID } from "../tool.js";
import type { DeployPublishOptions, DeployTarget } from "../../core/deploy-types.js";

test("BUG Q-JB04-20: cancelling deploy.publish during target preparation prevents publication", async () => {
  const controller = new AbortController();
  const published: string[] = [];
  const target: DeployTarget = {
    id: "target",
    checkReachability: async () => ({ reachable: true, statusCode: 200 }),
    publish: async ({ projectName }, options?: DeployPublishOptions & { signal?: AbortSignal }) => {
      await Promise.resolve();
      controller.abort();
      options?.signal?.throwIfAborted();
      published.push(projectName);
      return { targetId: "target", url: "https://demo.example", status: "ready" };
    },
  };
  const registry = createToolRegistry({});
  registry.register(createDeployPublishToolRegistration({ targets: [target] }, { policy: { authorize: () => "allow" } }));
  const result = await createToolExecutor({ registry }).execute({
    toolId: DEPLOY_PUBLISH_TOOL_ID, principal: { id: "operator" }, run: { id: "run" },
    input: { targetId: "target", files: [{ file: "index.html", data: "demo" }], projectName: "demo" },
  }, { signal: controller.signal });

  expect({ status: result.status, published }).toEqual({ status: "cancelled", published: [] });
});
