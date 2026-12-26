// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RoutineRow, RoutineSchedule } from "@jini-ai/core/contracts/site/routines";
import type { RecurringSchedulePicker } from "@jini-ai/ui";
import { createDictionaryTranslator } from "@jini-ai/core/text";
import { projectRoutineRow } from "../project-routine-row.js";
import { useRoutinesController, type RoutinesController, type RoutinesFocus, type RoutinesTimers } from "../Routines.hooks.js";
import { RoutineForm } from "../RoutineForm.js";
import { Routines, type RoutinesKit, type SchedulePickerHook } from "../Routines.js";
import { createRoutinesApi, RoutinesApiError, type RequestAdminJson, type RoutineDraft, type RoutinesApi } from "../routines-api.js";
import "@testing-library/jest-dom/vitest";
import { DataTable, RowMenu } from "../../../react/index.js";
import { RoutinesMount } from "../RoutinesMount.js";

afterEach(cleanup);

const row: RoutineRow = {
  id: "routine", name: "Digest", prompt: "Summarize", schedule: { kind: "hourly", minute: 15 },
  target: { mode: "create_each_run" }, skillId: null, agentId: null, model: null, creatorId: "owner", enabled: true,
  nextRunAt: null, revision: 3, createdAt: 1, updatedAt: 2,
  lastRun: { runId: "run", trigger: "scheduled", status: "running", startedAt: 1,
    catchUp: true, approvalState: "waiting", projectId: "project", conversationId: "chat", agentRunId: "agent" },
};

describe("routines", () => {
  it("projects Waiting for approval and Catch-up run together", () => {
    const view = projectRoutineRow({ row, locale: "en", t: createDictionaryTranslator({ featureDictionary: {} }) });
    expect(view.badges).toEqual(["Catch-up run", "Waiting for approval"]);
    expect(view.outcomeLabel).toBe("Running");
  });

  it("reloads a stale revision without retrying the write", async () => {
    const api: RoutinesApi = {
      list: vi.fn().mockResolvedValueOnce({ state: "ready", routines: [row] })
        .mockResolvedValueOnce({ state: "ready", routines: [{ ...row, revision: 9 }] }),
      create: vi.fn(), remove: vi.fn(),
      update: vi.fn().mockRejectedValue(new RoutinesApiError({ message: "Changed", status: 409, reason: "ROUTINE_CHANGED", errorId: null })),
    };
    const focus = { subscribe: () => () => {} };
    const timers = { setInterval: vi.fn(), clearInterval: vi.fn() };
    const { result } = renderHook(() => useRoutinesController({ api, visible: true, focus, timers }));
    await waitFor(() => expect(result.current.view.kind).toBe("ready"));
    await act(async () => { expect(await result.current.setEnabled({ row, enabled: false })).toBe(false); });
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(result.current.notice?.key).toBe("stale");
    expect(result.current.view).toEqual({ kind: "ready", routines: [{ ...row, revision: 9 }] });
  });
});

const draft = {
  name: "Weekly digest", prompt: "Summarize open work", agentId: "reviewer", model: null,
  schedule: { kind: "hourly", minute: 45 },
} as const;

function routineFormKit(): RoutinesKit {
  const unused = () => <></>;
  return {
    DataTable: unused, RowMenu: unused, ConfirmDialog: unused,
    RecurringSchedulePicker: ({ value, onChange }) => <>
      <output aria-label="Current schedule">{value.kind === "daily" ? `Daily at ${value.time} (${value.timezone})` : value.kind}</output>
      <button type="button" onClick={() => onChange({ kind: "hourly", minute: 45 })}>Choose hourly</button>
    </>,
  };
}
const useSchedulePicker: SchedulePickerHook = () => { throw new Error("picker UI is injected for this test"); };
const translateForm = createDictionaryTranslator({ featureDictionary: { es: { "New routine": "Nueva rutina", Name: "Nombre", "Desktop notice": "Solo escritorio" } } });

it("accepts ui's schedule picker as the kit's picker without a cast", () => {
  // The type check is the assertion: it fails if the two hook shapes drift apart.
  const asKitPicker = (picker: typeof RecurringSchedulePicker): RoutinesKit["RecurringSchedulePicker"] => picker;
  expect(asKitPicker).toBeTypeOf("function");
});

it("creates a routine from labelled fields, keeping the prompt and normalizing default agent/model values", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn();
  const onCancel = vi.fn();
  render(<RoutineForm row={null} onSave={onSave} onCancel={onCancel} useSchedulePicker={useSchedulePicker} kit={routineFormKit()}
    locale="es" t={translateForm} desktopNoticeKey="Desktop notice" />);
  const form = within(screen.getByRole("form", { name: "Nueva rutina" }));
  expect(form.getByText("Solo escritorio")).toBeInTheDocument();
  expect(form.getByLabelText("Current schedule")).toHaveTextContent(`Daily at 09:00 (${Intl.DateTimeFormat().resolvedOptions().timeZone})`);
  expect(form.getByRole("textbox", { name: "Nombre" })).toBeRequired();
  expect(form.getByRole("textbox", { name: "Prompt" })).toBeRequired();
  await user.type(form.getByRole("textbox", { name: "Nombre" }), "  Weekly digest  ");
  await user.type(form.getByRole("textbox", { name: "Prompt" }), "  Summarize open work  ");
  await user.type(form.getByRole("textbox", { name: "Agent" }), "  reviewer  ");
  await user.type(form.getByRole("textbox", { name: "Model" }), "   ");
  await user.click(form.getByRole("button", { name: "Choose hourly" }));
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ ...draft, prompt: "  Summarize open work  " });
  expect(onCancel).not.toHaveBeenCalled();
});

it("edits the row with a nondefault model and does not submit again on Cancel", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn();
  const onCancel = vi.fn();
  render(<RoutineForm row={{ ...row, agentId: "coder", model: "host-model" }} onSave={onSave} onCancel={onCancel}
    useSchedulePicker={useSchedulePicker} kit={routineFormKit()} locale="en" t={translateForm} desktopNoticeKey="Desktop notice" />);
  const form = within(screen.getByRole("form", { name: "Edit" }));
  expect(form.getByRole("textbox", { name: "Name" })).toHaveValue("Digest");
  expect(form.getByRole("textbox", { name: "Prompt" })).toHaveValue("Summarize");
  expect(form.getByRole("textbox", { name: "Agent" })).toHaveValue("coder");
  const model = form.getByRole("textbox", { name: "Model" });
  expect(model).toHaveValue("host-model");
  expect(form.getByLabelText("Current schedule")).toHaveTextContent("hourly");
  await user.clear(model);
  await user.type(model, "  next-model  ");
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ name: "Digest", prompt: "Summarize", agentId: "coder", model: "next-model", schedule: { kind: "hourly", minute: 15 } });
  expect(onCancel).not.toHaveBeenCalled();
  await user.click(form.getByRole("button", { name: "Cancel" }));
  expect(onCancel).toHaveBeenCalledTimes(1); // wired as onClick={onCancel}: React hands it the click event
  expect(onSave).toHaveBeenCalledTimes(1);
});

it("defaults content changes on and saves the owner turning them off alongside existing grants", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn();
  const grants = { actions: [{ toolId: "post", input: { channel: "news", text: "Draft" } }] };
  render(<RoutineForm row={{ ...row, grants }} onSave={onSave} onCancel={vi.fn()}
    useSchedulePicker={useSchedulePicker} kit={routineFormKit()} locale="en" t={translateForm} desktopNoticeKey="Desktop notice" />);
  const form = within(screen.getByRole("form", { name: "Edit" }));
  const content = form.getByRole("checkbox", { name: "Allow approved scheduled actions to change their content without asking again" });
  expect(content).toBeChecked();
  await user.click(content);
  expect(content).not.toBeChecked();
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(onSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ grants: { ...grants, allowContentChanges: false } }));
});

function controllerPorts(list: RoutinesApi["list"]) {
  const api: RoutinesApi = { list, create: async () => { throw new Error("unexpected create"); }, update: async () => { throw new Error("unexpected update"); },
    remove: async () => { throw new Error("unexpected removal"); } };
  const focus = { subscribe: vi.fn<RoutinesFocus["subscribe"]>(() => () => {}) };
  const timers = { setInterval: vi.fn<RoutinesTimers["setInterval"]>(), clearInterval: vi.fn<RoutinesTimers["clearInterval"]>() };
  return { api, focus, timers };
}

it("reports availability separately from failures and keeps loaded rows through a transient read error", async () => {
  const list = vi.fn<RoutinesApi["list"]>()
    .mockResolvedValueOnce({ state: "other-window", reason: "ROUTINES_LEASE_HELD", errorId: "lease-3" })
    .mockRejectedValueOnce(new RoutinesApiError({ message: "Broken", reason: null, errorId: "read-7", status: 500 }))
    .mockRejectedValueOnce("transport offline")
    .mockResolvedValueOnce({ state: "ready", routines: [row] })
    .mockRejectedValueOnce(new Error("refresh refused"));
  const ports = controllerPorts(list);
  const { result } = renderHook(() => useRoutinesController({ ...ports, visible: false }));
  expect(list).not.toHaveBeenCalled();
  await act(() => result.current.refresh());
  expect(result.current.view).toEqual({ kind: "unavailable", availability: "other-window", reason: "ROUTINES_LEASE_HELD", errorId: "lease-3" });
  await act(() => result.current.refresh());
  expect(result.current.view).toEqual({ kind: "failed", errorId: "read-7" });
  await act(() => result.current.refresh());
  expect(result.current.view).toEqual({ kind: "failed", errorId: null });
  await act(() => result.current.refresh());
  expect(result.current.view).toEqual({ kind: "ready", routines: [row] });
  await act(() => result.current.refresh());
  expect(result.current.view).toEqual({ kind: "ready", routines: [row] });
});

it.each(["success", "failure"] as const)("stops polling while hidden and drops a stale read %s", async (outcome) => {
  let resolve!: (result: Awaited<ReturnType<RoutinesApi["list"]>>) => void;
  let reject!: (error: unknown) => void;
  const pending = new Promise<Awaited<ReturnType<RoutinesApi["list"]>>>((yes, no) => { resolve = yes; reject = no; });
  const unavailable = { state: "assistant-off", reason: "ROUTINES_ASSISTANT_OFF", errorId: "assistant-3" } as const;
  const list = vi.fn<RoutinesApi["list"]>().mockResolvedValueOnce(unavailable).mockImplementationOnce(() => pending);
  const expectedView = { kind: "unavailable", availability: "assistant-off", reason: "ROUTINES_ASSISTANT_OFF", errorId: "assistant-3" };
  const ports = controllerPorts(list);
  const unsubscribe = vi.fn();
  const timer = Symbol("poll");
  ports.focus.subscribe.mockReturnValue(unsubscribe);
  ports.timers.setInterval.mockReturnValue(timer);
  const { result, rerender } = renderHook(({ visible }) => useRoutinesController({ ...ports, visible }), { initialProps: { visible: false } });
  expect(result.current.view).toEqual({ kind: "loading" });
  expect(list).not.toHaveBeenCalled();
  expect(ports.focus.subscribe).not.toHaveBeenCalled();
  expect(ports.timers.setInterval).not.toHaveBeenCalled();
  rerender({ visible: true });
  await waitFor(() => expect(result.current.view).toEqual(expectedView));
  const [tick, interval] = ports.timers.setInterval.mock.calls[0]!;
  expect(interval).toBe(30_000);
  act(() => tick());
  expect(list).toHaveBeenCalledTimes(2);
  rerender({ visible: false });
  expect(ports.timers.clearInterval).toHaveBeenCalledExactlyOnceWith(timer);
  expect(unsubscribe).toHaveBeenCalledExactlyOnceWith();
  await act(async () => {
    const failure = new RoutinesApiError({ message: "lease moved", status: 503, reason: "ROUTINES_LEASE_HELD", errorId: "old-lease" });
    if (outcome === "success") resolve({ state: "other-window", reason: "ROUTINES_LEASE_HELD", errorId: "old-lease" });
    else reject(failure);
  });
  expect(result.current.view).toEqual(expectedView);
});

it("sends the displayed delete revision, then lets the operator dismiss a stale deletion notice", async () => {
  const current = { ...row, revision: 19 };
  const list = vi.fn<RoutinesApi["list"]>().mockResolvedValueOnce({ state: "ready", routines: [row] })
    .mockResolvedValueOnce({ state: "ready", routines: [current] });
  const remove = vi.fn<RoutinesApi["remove"]>().mockRejectedValueOnce(
    new RoutinesApiError({ message: "Changed", status: 409, reason: "ROUTINE_CHANGED", errorId: "delete-1" }),
  );
  const ports = controllerPorts(list);
  const api = { ...ports.api, remove };
  const { result } = renderHook(() => useRoutinesController({ ...ports, api, visible: true }));
  await waitFor(() => expect(result.current.view).toEqual({ kind: "ready", routines: [row] }));
  await act(async () => { expect(await result.current.remove({ row })).toBe(false); });
  expect(remove).toHaveBeenCalledExactlyOnceWith({ id: "routine", revision: 3 });
  expect(result.current.view).toEqual({ kind: "ready", routines: [current] });
  expect(result.current.notice).toEqual({ key: "stale-delete", errorId: "delete-1" });
  act(() => result.current.dismissNotice());
  expect(result.current.notice).toBeNull();
});

it("uses create for a new draft and update with the displayed revision for an edit", async () => {
  const created = { ...row, ...draft, revision: 1 };
  const edited = { ...created, revision: 2, name: "Reviewed digest" };
  const list = vi.fn<RoutinesApi["list"]>().mockResolvedValueOnce({ state: "ready", routines: [created] })
    .mockResolvedValueOnce({ state: "ready", routines: [edited] });
  const create = vi.fn<RoutinesApi["create"]>().mockResolvedValue(created);
  const update = vi.fn<RoutinesApi["update"]>().mockResolvedValue(edited);
  const ports = controllerPorts(list);
  const api = { ...ports.api, create, update };
  const { result } = renderHook(() => useRoutinesController({ ...ports, api, visible: false }));
  await act(async () => { expect(await result.current.save({ draft, row: null })).toBe(true); });
  expect(create).toHaveBeenCalledExactlyOnceWith({ draft });
  expect(result.current.view).toEqual({ kind: "ready", routines: [created] });
  const change = { ...draft, name: "Reviewed digest" };
  await act(async () => { expect(await result.current.save({ draft: change, row: created })).toBe(true); });
  expect(update).toHaveBeenCalledExactlyOnceWith({ id: "routine", patch: change, expectedRevision: 1 });
  expect(result.current.view).toEqual({ kind: "ready", routines: [edited] });
});

const t = createDictionaryTranslator({ featureDictionary: {} });

it.each([
  { schedule: { kind: "daily", time: "17:35", timezone: "Europe/Paris" }, label: "Every day at 17:35 (Europe/Paris)" },
  { schedule: { kind: "weekdays", time: "06:20", timezone: "Asia/Tokyo" }, label: "Weekdays at 06:20 (Asia/Tokyo)" },
  { schedule: { kind: "weekly", weekday: 2, time: "21:10", timezone: "UTC" }, label: "Every week on Tuesday at 21:10 (UTC)" },
] satisfies { schedule: RoutineSchedule; label: string }[])("formats calendar schedules with their local time and zone: $label", ({ schedule, label }) => {
  expect(projectRoutineRow({ row: { ...row, schedule }, locale: "en", t }).scheduleLabel).toBe(label);
});

it("preserves unrecognized translation placeholders", () => {
  const translate = createDictionaryTranslator({ featureDictionary: { en: {
    "Every hour, {minute} minutes past the hour": "At :{minute} {suffix}",
  } } });
  expect(projectRoutineRow({ row, locale: "en", t: translate }).scheduleLabel).toBe("At :15 {suffix}");
});

it("sends encoded routine revisions through the selected admin base", async () => {
  const basePath = "/workspace/routines";
  const draft: RoutineDraft = { name: "Review", prompt: "Review the sprint", schedule: { kind: "hourly", minute: 23 }, agentId: null, model: null };
  const created = { ...row, ...draft, id: "a/b ?", revision: 1 };
  const paused = { ...created, enabled: false, revision: 2 };
  const request = vi.fn<RequestAdminJson>()
    .mockResolvedValueOnce({ routines: [row] })
    .mockResolvedValueOnce({ routines: "not an array" })
    .mockResolvedValueOnce({ routine: created })
    .mockResolvedValueOnce({ routine: paused })
    .mockResolvedValueOnce(undefined);
  const api = createRoutinesApi({ requestAdminJson: request, basePath });
  await expect(api.list()).resolves.toEqual({ state: "ready", routines: [row] });
  await expect(api.list()).resolves.toEqual({ state: "ready", routines: [] });
  await expect(api.create({ draft })).resolves.toEqual(created);
  await expect(api.update({ id: created.id, patch: { enabled: false }, expectedRevision: 1 })).resolves.toEqual(paused);
  await expect(api.remove({ id: created.id, revision: 2 })).resolves.toBeUndefined();
  expect(request.mock.calls).toEqual([
    [{ path: "", method: "GET" }, { basePath }],
    [{ path: "", method: "GET" }, { basePath }],
    [{ path: "", method: "POST", body: draft }, { basePath }],
    [{ path: "/a%2Fb%20%3F", method: "PATCH", body: { enabled: false, expectedRevision: 1 } }, { basePath }],
    [{ path: "/a%2Fb%20%3F?revision=2", method: "DELETE" }, { basePath }],
  ]);
});

it.each([
  ["ROUTINES_UNAVAILABLE", "desktop-only"],
  ["ROUTINES_ASSISTANT_OFF", "assistant-off"],
  ["ROUTINES_LEASE_HELD", "other-window"],
  ["ROUTINES_STORE_OPEN_FAILED", "error"],
])("maps known service refusal %s to %s", async (reason, state) => {
  const request = vi.fn<RequestAdminJson>().mockRejectedValue({
    status: 503, body: { details: { reason }, errorId: "incident-9", error: { details: { reason: "OTHER" }, errorId: "ignored" } },
  });
  const api = createRoutinesApi({ requestAdminJson: request, basePath: "/routines" });
  await expect(api.list()).resolves.toEqual({ state, reason, errorId: "incident-9" });
});

it("surfaces nested stale errors and malformed failures without mistaking them for refusals", async () => {
  const request = vi.fn<RequestAdminJson>()
    .mockRejectedValueOnce(Object.assign(new Error("Reload before updating"), {
      status: 409, body: { error: { errorId: "old-rev", details: { reason: "ROUTINE_CHANGED" } } },
    }))
    .mockRejectedValueOnce({ status: 503, body: { details: { reason: "SOME_OTHER_SERVICE" } } })
    .mockRejectedValueOnce({ status: 503, body: { details: { reason: 42 }, errorId: 8 } })
    .mockRejectedValueOnce({ status: 500, body: { details: { reason: "ROUTINES_UNAVAILABLE" } } })
    .mockRejectedValueOnce("connection closed");
  const api = createRoutinesApi({ requestAdminJson: request, basePath: "/routines" });
  await expect(api.update({ id: "routine", patch: { enabled: true }, expectedRevision: 1 })).rejects.toMatchObject({
    name: "RoutinesApiError", message: "Reload before updating", status: 409, reason: "ROUTINE_CHANGED", errorId: "old-rev", stale: true,
  });
  await expect(api.list()).rejects.toMatchObject({ status: 503, reason: "SOME_OTHER_SERVICE", errorId: null, stale: false });
  await expect(api.list()).rejects.toMatchObject({ status: 503, reason: null, errorId: null, stale: false });
  await expect(api.list()).rejects.toMatchObject({ status: 500, reason: "ROUTINES_UNAVAILABLE", stale: false });
  await expect(api.list()).rejects.toMatchObject({ message: "Request failed", status: 0, reason: null, errorId: null, stale: false });
});

const kit: RoutinesKit = {
  DataTable, RowMenu,
  ConfirmDialog: ({ open, title, body, cancelLabel, confirmLabel, onCancel, onConfirm }) => open
    ? <div role="dialog" aria-label={String(title)}>{body}
        <button type="button" onClick={() => onCancel()}>{cancelLabel}</button>
        <button type="button" onClick={() => onConfirm()}>{confirmLabel}</button>
      </div>
    : <></>,
  RecurringSchedulePicker: ({ value, onChange }) => <button type="button" onClick={() => onChange({ kind: "hourly", minute: 47 })}>{value.kind === "hourly" ? `Minute ${value.minute}` : "Change schedule"}</button>,
};

function routinesProps(view: RoutinesController["view"], notice: RoutinesController["notice"] = null) {
  const controller = {
    view, notice, busyId: null, refresh: vi.fn<RoutinesController["refresh"]>(),
    save: vi.fn<RoutinesController["save"]>().mockResolvedValue(true),
    setEnabled: vi.fn<RoutinesController["setEnabled"]>().mockResolvedValue(true),
    remove: vi.fn<RoutinesController["remove"]>().mockResolvedValue(true), dismissNotice: vi.fn(),
  };
  const props = {
    kit, t, locale: "en", theme: "night", visible: true,
    desktopNoticeKey: "Keep the desktop open.",
    unavailableKeys: { ROUTINES_ASSISTANT_OFF: "Turn on the assistant to run routines." },
    useRoutinesController: vi.fn((_required: { visible: boolean }) => controller),
    useSchedulePicker: () => { throw new Error("The harness exposes only its schedule editor button"); },
    useConversationDeepLink: () => ({ hrefFor: ({ conversationId }: { conversationId: string }) => `/chats/${conversationId}` }),
  };
  return { props, controller };
}

it("does not mount the controller during a disabled rollout", () => {
  const { props } = routinesProps({ kind: "loading" });
  const mount = {
    ...props, visible: false, useAdminLocaleHook: () => "fr",
    t: createDictionaryTranslator({ featureDictionary: { fr: { Routines: "Routines planifiées" } } }),
  };
  const view = render(<RoutinesMount {...mount} releaseEnabled={false} />);
  expect(screen.queryByRole("region")).toBeNull();
  expect(props.useRoutinesController).not.toHaveBeenCalled();
  view.rerender(<RoutinesMount {...mount} releaseEnabled />);
  expect(screen.getByRole("region", { name: "Routines planifiées" })).toHaveAttribute("data-theme", "night");
  expect(props.useRoutinesController).toHaveBeenLastCalledWith({ visible: false });
});

it("shows loading, load failures, and refused service without enabling writes", () => {
  const { rerender } = render(<Routines {...routinesProps({ kind: "loading" }).props} />);
  expect(screen.getByRole("status")).toHaveTextContent("Loading routines…");
  expect(screen.queryByRole("button", { name: "New routine" })).toBeNull();

  rerender(<Routines {...routinesProps({ kind: "failed", errorId: "load-18" }).props} />);
  expect(screen.getByRole("alert")).toHaveTextContent("Could not load routines. (load-18)");
  expect(screen.queryByRole("table")).toBeNull();

  rerender(<Routines {...routinesProps({ kind: "failed", errorId: null }).props} />);
  expect(screen.getByRole("alert").textContent).toBe("Could not load routines.");

  rerender(<Routines {...routinesProps({
    kind: "unavailable", availability: "assistant-off", reason: "ROUTINES_ASSISTANT_OFF", errorId: "ref-20",
  }, { key: "stale-delete", errorId: null }).props} />);
  expect(screen.getByRole("status").textContent).toBe("Turn on the assistant to run routines. (ref-20)");
  expect(screen.getByRole("status")).toHaveAttribute("data-routines-state", "assistant-off");
  expect(screen.getByRole("alert").textContent).toBe("This routine was already deleted or changed. The list has been reloaded.");
  expect(screen.queryByRole("button", { name: "New routine" })).toBeNull();

  for (const reason of ["ROUTINES_UNAVAILABLE", null] as const) {
    rerender(<Routines {...routinesProps({ kind: "unavailable", availability: "desktop-only", reason, errorId: null }).props} />);
    expect(screen.getByRole("status").textContent).toBe("Routines run only while the desktop app is open.");
  }
});

it("changes only the routine selected in its row menu", async () => {
  const user = userEvent.setup();
  const paused: RoutineRow = { ...row, id: "another", name: "Monthly report", enabled: false, lastRun: null, model: "model-8", agentId: "agent-3" };
  const completed: RoutineRow = {
    ...row, id: "completed", name: "Archive", nextRunAt: Date.UTC(2026, 7, 2, 14, 30),
    lastRun: { runId: "archive-run", trigger: "scheduled", status: "succeeded", startedAt: Date.UTC(2026, 7, 1, 14),
      completedAt: Date.UTC(2026, 7, 1, 14, 11), approvalState: "none", projectId: "project", conversationId: "", agentRunId: "agent" },
  };
  const { props, controller } = routinesProps({ kind: "ready", routines: [row, paused, completed] });
  render(<Routines {...props} />);
  const digestRow = screen.getByRole("row", { name: /Digest/ });
  const reportRow = screen.getByRole("row", { name: /Monthly report/ });
  expect(within(digestRow).getByRole("link", { name: "Open conversation" })).toHaveAttribute("href", "/chats/chat");
  expect(within(digestRow).getByRole("cell", { name: "Every hour, 15 minutes past the hour" }).textContent).toBe("Every hour, 15 minutes past the hour");
  expect(within(digestRow).getByText("Catch-up run")).toBeVisible();
  expect(within(reportRow).getByText("Paused")).toBeVisible();
  expect(within(reportRow).getByRole("cell", { name: "agent-3 · model-8" })).toHaveTextContent("agent-3 · model-8");
  expect(within(reportRow).getByRole("cell", { name: "Never run" })).toHaveTextContent("Never run");
  expect(within(reportRow).queryByRole("link")).toBeNull();
  const archiveRow = within(screen.getByRole("row", { name: /Archive/ }));
  expect(archiveRow.getByRole("cell", { name: /Aug 2, 2026, 2:30\sPM/ })).toBeVisible();
  expect(archiveRow.getByRole("cell", { name: /Succeeded Aug 1, 2026, 2:11\sPM/ })).toBeVisible();
  expect(archiveRow.queryByRole("link")).toBeNull();

  async function choose(name: string, action: string) {
    await user.click(screen.getByRole("button", { name: `Routines: ${name}` }));
    await user.click(await screen.findByRole("menuitem", { name: action }));
  }

  await choose("Monthly report", "Resume routine");
  expect(controller.setEnabled.mock.calls).toEqual([[{ row: paused, enabled: true }]]);
  await choose("Digest", "Pause routine");
  const pause = screen.getByRole("dialog", { name: "Pause routine" });
  expect(pause).toHaveTextContent("It will not run until you resume it.");
  expect(controller.setEnabled).toHaveBeenCalledTimes(1);
  await user.click(within(pause).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(controller.setEnabled).toHaveBeenCalledTimes(1);
  await choose("Digest", "Pause routine");
  await user.click(within(screen.getByRole("dialog", { name: "Pause routine" })).getByRole("button", { name: "Pause routine" }));
  expect(controller.setEnabled.mock.calls).toEqual([[{ row: paused, enabled: true }], [{ row, enabled: false }]]);

  await choose("Monthly report", "Delete routine");
  const deletion = screen.getByRole("dialog", { name: "Delete routine" });
  expect(deletion).toHaveTextContent("A run already in progress will finish.");
  expect(controller.remove).not.toHaveBeenCalled();
  await user.click(within(deletion).getByRole("button", { name: "Delete routine" }));
  expect(controller.remove.mock.calls).toEqual([[{ row: paused }]]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps rejected edits open and closes the form after a successful retry", async () => {
  const user = userEvent.setup();
  const { props, controller } = routinesProps({ kind: "ready", routines: [row] }, { key: "save-failed", errorId: "write-9" });
  controller.save.mockResolvedValueOnce(false);
  render(<Routines {...props} />);
  expect(screen.getByRole("alert")).toHaveTextContent("We could not save this routine. Nothing was changed. (write-9)");
  await user.click(screen.getByRole("button", { name: "Routines: Digest" }));
  await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
  const form = screen.getByRole("form", { name: "Edit" });
  const name = within(form).getByRole("textbox", { name: "Name" });
  expect(name).toHaveValue("Digest");
  await user.clear(name);
  await user.type(name, " Weekly digest ");
  await user.click(within(form).getByRole("button", { name: "Minute 15" }));
  const save = within(form).getByRole("button", { name: "Save" });
  await user.click(save);
  expect(screen.getByRole("form", { name: "Edit" })).toContainElement(save);
  const draft = { name: "Weekly digest", prompt: "Summarize", schedule: { kind: "hourly", minute: 47 }, agentId: null, model: null };
  expect(controller.save.mock.calls).toEqual([[{ draft, row }]]);
  await user.click(save);
  await waitFor(() => expect(screen.queryByRole("form", { name: "Edit" })).toBeNull());
  expect(controller.save.mock.calls).toEqual([[{ draft, row }], [{ draft, row }]]);
});

it("shows an empty ready list and sends a create draft without a source row", async () => {
  const user = userEvent.setup();
  const { props, controller } = routinesProps({ kind: "ready", routines: [] });
  render(<Routines {...props} />);
  expect(screen.getByText("No routines yet")).toBeVisible();
  const add = screen.getByRole("button", { name: "New routine" });
  await user.click(add);
  await user.click(within(screen.getByRole("form", { name: "New routine" })).getByRole("button", { name: "Cancel" }));
  expect(controller.save).not.toHaveBeenCalled();
  expect(screen.queryByRole("form")).toBeNull();

  await user.click(add);
  const form = within(screen.getByRole("form", { name: "New routine" }));
  await user.type(form.getByRole("textbox", { name: "Name" }), "Sprint digest");
  await user.type(form.getByRole("textbox", { name: "Prompt" }), "Review the sprint");
  await user.click(form.getByRole("button", { name: "Change schedule" }));
  await user.click(form.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
  expect(controller.save.mock.calls).toEqual([[{ row: null, draft: {
    name: "Sprint digest", prompt: "Review the sprint", schedule: { kind: "hourly", minute: 47 }, agentId: null, model: null,
  } }]]);
});

it("does not treat an inherited JavaScript property name as a service refusal", async () => {
  const request = vi.fn<RequestAdminJson>().mockRejectedValue({ status: 503, body: { details: { reason: "constructor" } } });
  const api = createRoutinesApi({ requestAdminJson: request, basePath: "/routines" });
  await expect(api.list()).rejects.toMatchObject({ name: "RoutinesApiError", status: 503, reason: "constructor" });
});

it("reports a write failure that is not a routines error as a plain save failure without reloading", async () => {
  const list = vi.fn<RoutinesApi["list"]>().mockResolvedValue({ state: "ready", routines: [row] });
  const ports = controllerPorts(list);
  const remove = vi.fn<RoutinesApi["remove"]>().mockRejectedValueOnce(new Error("socket closed"))
    .mockRejectedValueOnce(new RoutinesApiError({ message: "Store write failed", status: 500, reason: null, errorId: "write-5" }));
  const api = { ...ports.api, remove };
  const { result } = renderHook(() => useRoutinesController({ ...ports, api, visible: true }));
  await waitFor(() => expect(result.current.view).toEqual({ kind: "ready", routines: [row] }));
  await act(async () => { expect(await result.current.remove({ row })).toBe(false); });
  expect(remove).toHaveBeenCalledExactlyOnceWith({ id: "routine", revision: 3 });
  expect(result.current.notice).toEqual({ key: "save-failed", errorId: null });
  expect(result.current.busyId).toBeNull();
  expect(list).toHaveBeenCalledTimes(1);
  await act(async () => { expect(await result.current.remove({ row })).toBe(false); });
  expect(result.current.notice).toEqual({ key: "save-failed", errorId: "write-5" });
  expect(remove).toHaveBeenCalledTimes(2);
  expect(list).toHaveBeenCalledTimes(1);
});

it("ignores a confirm click that lands while the dialog is already closing", async () => {
  const user = userEvent.setup();
  const { props, controller } = routinesProps({ kind: "ready", routines: [row] });
  const closing: RoutinesKit = {
    ...kit,
    ConfirmDialog: ({ open, title, confirmLabel, onConfirm }) => (
      <div role="dialog" aria-label={String(title)} data-open={String(open)}>
        <button type="button" onClick={() => onConfirm()}>{confirmLabel}</button>
      </div>
    ),
  };
  render(<Routines {...props} kit={closing} />);
  await user.click(screen.getByRole("button", { name: "Routines: Digest" }));
  await user.click(await screen.findByRole("menuitem", { name: "Pause routine" }));
  const dialog = screen.getByRole("dialog", { name: "Pause routine" });
  expect(dialog).toHaveAttribute("data-open", "true");
  await user.click(within(dialog).getByRole("button", { name: "Pause routine" }));
  expect(controller.setEnabled.mock.calls).toEqual([[{ row, enabled: false }]]);
  expect(dialog).toHaveAttribute("data-open", "false");
  const thrown: unknown[] = [];
  const onError = (event: ErrorEvent) => { thrown.push(event.error); event.preventDefault(); };
  window.addEventListener("error", onError);
  try {
    await user.click(within(dialog).getByRole("button", { name: "Pause routine" }));
  } finally {
    window.removeEventListener("error", onError);
  }
  expect(thrown).toEqual([]);
  expect(controller.setEnabled).toHaveBeenCalledTimes(1);
  expect(controller.remove).not.toHaveBeenCalled();
});

it("loads the selected routine's own content setting when switching editors", async () => {
  const user = userEvent.setup();
  const second = { ...row, id: "other", name: "Report", grants: { allowContentChanges: false } };
  const { props, controller } = routinesProps({ kind: "ready", routines: [row, second] });
  render(<Routines {...props} />);
  for (const name of ["Digest", "Report"]) {
    await user.click(screen.getByRole("button", { name: `Routines: ${name}` }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
  }
  const form = within(screen.getByRole("form", { name: "Edit" }));
  expect(form.getByRole("checkbox")).not.toBeChecked();
  expect(form.getByRole("textbox", { name: "Name" })).toHaveValue("Report");
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(controller.save).toHaveBeenCalledWith({ row: second, draft: expect.not.objectContaining({ grants: expect.anything() }) });
});

it("keeps the new content setting open when the previous save finishes", async () => {
  const user = userEvent.setup();
  const { props, controller } = routinesProps({ kind: "ready", routines: [row] });
  let finish!: (saved: boolean) => void;
  controller.save.mockReturnValueOnce(new Promise<boolean>(resolve => { finish = resolve; }));
  render(<Routines {...props} />);
  await user.click(screen.getByRole("button", { name: "Routines: Digest" }));
  await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  await user.click(screen.getByRole("button", { name: "New routine" }));
  const setting = within(screen.getByRole("form", { name: "New routine" })).getByRole("checkbox");
  await user.click(setting);
  await act(async () => finish(true));
  expect(setting).toBeInTheDocument();
  expect(setting).not.toBeChecked();
});
