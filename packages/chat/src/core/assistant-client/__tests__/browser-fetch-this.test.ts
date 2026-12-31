import { browserLikeFetch } from "@jini-ai/core/contracts/runtime/testing";
import { expect, it, vi } from "vitest";
import { notices } from "../../run-events/__tests__/fixture.js";
import { createA2uiActionPoster } from "../a2ui-action-poster.js";
import type { AgUiRunClient } from "../ag-ui-transport.js";
import { createChatAttachmentValidator } from "../attachment-liveness.js";
import { createAssistantTransportClient, type AssistantTransportPorts } from "../transport.js";

/** @file A host may hand these ports the page's own `fetch`, which rejects any other `this`. */

function transportWith(fetch: typeof globalThis.fetch) {
  const ports: AssistantTransportPorts = {
    runsUrl: "/runs", byokTurnUrl: "/byok", byokRunIdPrefix: "byok:", notices,
    mintId: () => "minted", fetch,
    projectPrompt: ({ prompt }) => prompt,
    projectInput: ({ input }) => input,
    bindRun: () => {}, runBinding: () => undefined, followRun: () => {},
    acceptRun: async () => new Response("{}"),
    agUi: { isAgUiRunId: () => false } as unknown as AgUiRunClient,
  };
  const client = createAssistantTransportClient({ ports }, {});
  return client.createAssistantTransport({ options: { getExecutionConfig: () => ({ mode: "byok", byok: { protocol: "anthropic", apiKey: "k", baseUrl: "", model: "m" } }) } }, {});
}

it("reads status, cancels and starts a BYOK turn with a browser fetch", async () => {
  const requested: string[] = [];
  const transport = transportWith(browserLikeFetch({ globalObject: globalThis, respond: (url) => {
    requested.push(url);
    return url === "/byok" ? new Response("event: end\ndata: {}\n\n") : new Response(JSON.stringify({ run: { state: "running" } }));
  } }));

  await expect(transport.fetchRunStatus!("run-1")).resolves.toBe("running");
  await transport.stopRun!("run-1");
  const done = vi.fn();
  await transport.startRun(
    { history: [{ id: "u1", role: "user", content: "hi" }], signal: new AbortController().signal },
    { onEvent: () => {}, onDone: done, onError: (error) => { throw error; } },
  );
  await vi.waitFor(() => expect(done).toHaveBeenCalled());

  expect(requested).toEqual(["/runs/run-1", "/runs/run-1/cancel", "/byok"]);
});

it("delivers an A2UI action with a browser fetch", async () => {
  const reportFailure = vi.fn();
  const post = createA2uiActionPoster({ baseUrl: "", path: "/actions", fetch: browserLikeFetch({ globalObject: globalThis, respond: () => new Response("{}") }), reportFailure });
  await expect(post("run-1", { action: { surfaceId: "s1" } })).resolves.toEqual({ ok: true });
  expect(reportFailure).not.toHaveBeenCalled();
});

it("probes a saved attachment with a browser fetch", async () => {
  const validate = createChatAttachmentValidator({
    fetch: browserLikeFetch({ globalObject: globalThis, respond: () => new Response(null) }),
    endpoint: ({ ref }) => `/a/${ref}`, isSupportedRef: () => true, maxProbedAttachments: 1,
  });
  const saved = [{ path: "attachment:a", name: "a.png", kind: "image" as const }];
  await expect(validate(saved)).resolves.toEqual(saved);
});
