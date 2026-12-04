// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { createAgentScreenContextStore, readAgentScreenContext, resetAgentScreenContext, type AgentScreenEntry, type AgentScreenRoute } from "../../lib/agent-screen-context.js";
import { useAgentScreenEntry, useAgentScreenRoute } from "../use-agent-screen-context.hooks.js";

afterEach(resetAgentScreenContext);

it("publishes the route and the resolved entry and removes the entry when the editor loses it", () => {
  type Route = { path: string; view: string | null };
  type Editor = { entry: AgentScreenEntry | null };
  const editorRoute: Route = { path: "/pages/7", view: "editor" };
  const noEntry: Editor = { entry: null };
  const route = renderHook(({ path, view }: Route) =>
    useAgentScreenRoute({ path, section: "pages", view }), { initialProps: editorRoute });
  const editor = renderHook(({ entry }: Editor) => useAgentScreenEntry({ entry }), { initialProps: noEntry });
  expect(readAgentScreenContext()).toEqual({ path: "/pages/7", section: "pages", view: "editor", drawingSurface: "chat" });
  editor.rerender({ entry: { kind: "page", id: "7", title: "Report", slug: "report", status: "draft" } });
  expect(readAgentScreenContext()?.entry).toStrictEqual({ kind: "page", id: "7", title: "Report", slug: "report", status: "draft" });
  editor.rerender({ entry: { kind: "page", id: "7", title: "Renamed report" } });
  expect(readAgentScreenContext()?.entry).toStrictEqual({ kind: "page", id: "7", title: "Renamed report" });
  editor.rerender({ entry: null });
  route.rerender({ path: "/pages", view: null });
  expect(readAgentScreenContext()).toStrictEqual({ path: "/pages", section: "pages", drawingSurface: "chat" });
  route.unmount();
  expect(readAgentScreenContext()).toBeUndefined();
});

it("reads live selection and clears route-bound details on navigation, editor unmount and session loss", () => {
  const session = new AbortController();
  const store = createAgentScreenContextStore({ session: session.signal });
  const page = { path: "/pages/a", section: "pages", view: "page-editor", navigationKey: "first" };
  const list = { path: "/pages", section: "pages", view: null };
  const entry = { id: "a", kind: "page", title: "A" };
  let selection = { source: "html", start: 1, end: 2, text: "a" };
  const readEditor = () => ({ mode: "html", savedVersion: 3, draftRevision: 7, selection });

  const route = renderHook(current => useAgentScreenRoute(current, { store }), { initialProps: page as AgentScreenRoute });
  const editor = renderHook(() => useAgentScreenEntry({ entry, readEditor }, { store, route: page }));
  expect(store.readContext()?.editor?.selection).toEqual(selection);
  selection = { source: "html", start: 2, end: 502, text: "x".repeat(500) };
  expect(store.readContext()?.editor?.selection).toEqual({ ...selection, text: "x".repeat(256) });

  route.rerender(list);
  expect(store.readContext()).toStrictEqual({ path: "/pages", section: "pages", drawingSurface: "chat" });
  const revisit = { ...page, navigationKey: "second" };
  route.rerender(revisit);
  expect(store.readContext()?.entry).toBeUndefined();

  editor.unmount();
  const replacement = renderHook(() => useAgentScreenEntry({ entry, readEditor }, { store, route: revisit }));
  expect(store.readContext()?.entry).toEqual(entry);
  replacement.unmount();
  expect(store.readContext()?.entry).toBeUndefined();
  session.abort();
  expect(store.readContext()).toBeUndefined();
});
