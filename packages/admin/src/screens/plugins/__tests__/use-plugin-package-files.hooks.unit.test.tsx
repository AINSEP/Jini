// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ClientFacingError } from "@jini-ai/core/contracts/server";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { useAgentPluginDetailsModal } from "../hooks/use-agent-plugin-details-modal.hooks.js";
import { usePluginPackageFiles } from "../hooks/use-plugin-package-files.hooks.js";
import type { PackageFilesListing } from "../rules.js";
import { makeRules } from "./plugin-rules-fixture.js";
import { deferred, english, PluginQueryHarness } from "./plugin-hook-test-fixtures.js";

const rules = makeRules();
const listing = (path: string, content: string): PackageFilesListing => ({
  truncated: false, files: [{ relativePath: path, sizeBytes: content.length, content, omitted: null }],
});

it("never exposes a previous plugin's late listing under the current viewer", async () => {
  const old = deferred<PackageFilesListing>();
  const next = deferred<PackageFilesListing>();
  const getPluginFiles = vi.fn(({ id }: { id: string }) => {
    if (id === "old-site") return old.promise;
    if (id === "new-site") return next.promise;
    throw new Error(`unexpected plugin ${id}`);
  });
  const { result, rerender } = renderHook(({ pluginId }) => usePluginPackageFiles({
    pluginId, port: { getPluginFiles }, t: english, rules,
  }), { initialProps: { pluginId: "old-site" }, wrapper: PluginQueryHarness });
  await waitFor(() => expect(getPluginFiles).toHaveBeenCalledWith({ id: "old-site" }));
  expect(result.current.status).toEqual({ role: "status", text: "Loading package files…" });
  rerender({ pluginId: "new-site" });
  await waitFor(() => expect(getPluginFiles).toHaveBeenCalledWith({ id: "new-site" }));
  await act(async () => { next.resolve({ truncated: true, files: [
    ...listing("readme.md", "Instructions").files, ...listing("plugin.json", "New manifest").files,
  ] }); });
  expect(result.current.selectedFile).toEqual({ relativePath: "plugin.json", content: "New manifest" });
  act(() => result.current.selectFile("readme.md"));
  expect(result.current.selectedFile).toEqual({ relativePath: "readme.md", content: "Instructions" });
  await act(async () => { old.resolve(listing("old.md", "Old notes")); });
  expect(result.current.files.map(file => file.relativePath)).toEqual(["readme.md", "plugin.json"]);
  expect(result.current.selectedFile).toEqual({ relativePath: "readme.md", content: "Instructions" });
});

it("separates site and agent packages with the same id and displays a described read refusal", async () => {
  const sitePort = { getPluginFiles: vi.fn(async () => listing("plugin.json", "Site manifest")) };
  const agentPort = { getPluginFiles: vi.fn(async () => { throw "agent gateway refused"; }) };
  const translator = (key: string) => `ui: ${key}`;
  const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });
  const { result } = renderHook(() => ({
    site: usePluginPackageFiles({ pluginId: "notes", port: sitePort, t: english, rules, reporter }),
    agent: usePluginPackageFiles({ pluginId: "notes", queryRoot: "agent-plugins", port: agentPort, t: translator, rules, reporter }),
  }), { wrapper: PluginQueryHarness });
  await waitFor(() => expect(result.current.agent.status).toEqual({ role: "alert", text: "ui: failed to load package files (error ERR-1111-1111-1111-0001)" }));
  expect(reports).toHaveLength(1);
  expect(result.current.agent.files).toEqual([]);
  expect(result.current.site.selectedFile).toEqual({ relativePath: "plugin.json", content: "Site manifest" });
  expect(sitePort.getPluginFiles).toHaveBeenCalledWith({ id: "notes" });
  expect(agentPort.getPluginFiles).toHaveBeenCalledWith({ id: "notes" });
});

it("reads a names-only file through the host's content reader", async () => {
  const getAgentPluginFiles = vi.fn(async () => ({ pluginId: "notes", truncated: false,
    limits: { maxFiles: 200, maxEntries: 200, maxFileBytes: 65536, maxTotalBytes: 1048576 }, files: [
    { relativePath: "plugin.json", sizeBytes: 2, content: null, omitted: "unreadable" as const },
  ] }));
  const getAgentPluginFileContent = vi.fn(async () => ({ content: "{}" }));
  const port = { getAgentPluginFiles, getAgentPluginFileContent };
  const { result } = renderHook(() => useAgentPluginDetailsModal({ pluginId: "notes", port, t: english, rules }), { wrapper: PluginQueryHarness });
  await waitFor(() => expect(result.current.selectedFile).toEqual({ relativePath: "plugin.json", content: "{}" }));
  expect(getAgentPluginFileContent).toHaveBeenCalledWith({ pluginId: "notes", relativePath: "plugin.json" });
});

it("records a failed file read and shows its error id", async () => {
  const getAgentPluginFiles = vi.fn(async () => ({ pluginId: "notes", truncated: false,
    limits: { maxFiles: 200, maxEntries: 200, maxFileBytes: 65536, maxTotalBytes: 1048576 }, files: [
    { relativePath: "plugin.json", sizeBytes: 2, content: null, omitted: "unreadable" as const },
  ] }));
  const getAgentPluginFileContent = vi.fn(async () => { throw new Error("disk read failed"); });
  const port = { getAgentPluginFiles, getAgentPluginFileContent };
  const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0002"], iso: "2026-01-01T00:00:00.000Z" });
  const { result } = renderHook(() => useAgentPluginDetailsModal({ pluginId: "notes", port, t: english, rules, reporter }), { wrapper: PluginQueryHarness });
  await waitFor(() => expect(result.current.selectedFile).toEqual({ relativePath: "plugin.json", content: null,
    unavailableReason: "This file could not be read. (error ERR-1111-1111-1111-0002)" }));
  expect(reports).toHaveLength(1);
});


it("keeps an approved package read refusal and its code in the viewer", async () => {
  const getPluginFiles = vi.fn(async () => {
    throw new ClientFacingError({ apiError: { code: "NOT_FOUND", message: "This package no longer exists. Refresh the list." } });
  });
  const { reporter, reports } = createRecordingReporter({ ids: [], iso: "2026-01-01T00:00:00.000Z" });
  const { result } = renderHook(() => usePluginPackageFiles({
    pluginId: "notes", port: { getPluginFiles }, t: english, rules, reporter,
  }), { wrapper: PluginQueryHarness });

  await waitFor(() => expect(result.current.status).toEqual({
    role: "alert", text: "[NOT_FOUND] This package no longer exists. Refresh the list.",
  }));
  expect(reports).toEqual([]);
});
