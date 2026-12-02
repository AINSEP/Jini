import { expect, it, vi } from "vitest";
import { bindDurableRunSubscription } from "../durable-run-subscription.js";
import { subscriptionEnded, type TrackedRunHandlers } from "../stream-activity.js";

it("shares accepted identities across subscriptions while isolating different hosts", () => {
  const follow = vi.fn<Parameters<typeof bindDurableRunSubscription<{ label: string }>>[0]["deps"]["follow"]>(() => () => {});
  const notices = { label: "Host notice" };
  const host = bindDurableRunSubscription({ notices, deps: { follow } });
  const otherHost = bindDurableRunSubscription({ notices, deps: { follow } });
  const binding = { messageId: "answer", conversationId: "chat" };
  host.durableRunBindings.set("run", binding);
  const handlers: TrackedRunHandlers = { onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn() };
  const ports = { read: vi.fn(async () => null), stream: vi.fn(() => () => {}), schedule: vi.fn(() => () => {}) };
  const signal = new AbortController().signal;
  const options = {};
  host.followDurableRun({ runId: "run", handlers, ports, signal, binding }, options);
  host.followDurableRun({ runId: "continued", handlers, ports });
  const [first, forwardedOptions] = follow.mock.calls[0]!;
  expect(first).toMatchObject({ runId: "run", binding, signal, handlers, notices });
  expect(first.notices).toBe(notices);
  expect(first.bindings).toBe(host.durableRunBindings);
  expect(first.bindings.get("run")).toBe(binding);
  expect(follow.mock.calls[1]![0].bindings).toBe(first.bindings);
  expect(forwardedOptions).toBe(options);
  expect(otherHost.durableRunBindings.size).toBe(0);
});

it("keeps gone-read and disposal activity release when the follower is bound", async () => {
  const order: string[] = [];
  const follow = vi.fn<Parameters<typeof bindDurableRunSubscription<string>>[0]["deps"]["follow"]>(() => () => { order.push("stop"); });
  const host = bindDurableRunSubscription({ notices: "Host notice", deps: { follow } });
  const handlers: TrackedRunHandlers = { onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    [subscriptionEnded]: () => { order.push("release"); } };
  const ports = { read: vi.fn(async () => "gone" as const), stream: vi.fn(() => () => {}), schedule: vi.fn(() => () => {}) };
  const stop = host.followDurableRun({ runId: "gone", handlers, ports });
  const wrappedPorts = follow.mock.calls[0]![0].ports;
  const read = { runId: "gone", messageId: "answer" };
  expect(await wrappedPorts.read(read, { recover: false })).toBe("gone");
  expect(ports.read).toHaveBeenCalledExactlyOnceWith(read, { recover: false });
  expect(order).toEqual(["release"]);
  expect(handlers.onDone).not.toHaveBeenCalled();
  stop();
  expect(order).toEqual(["release", "stop", "release"]);
});
