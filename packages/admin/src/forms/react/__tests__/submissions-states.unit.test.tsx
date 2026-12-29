import { publishContentRefresh } from "../../../shell/lib/content-refresh-bus.js";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { AdminApiError } from '@jini-ai/core/admin-runtime';
import { act, cleanup, render, renderHook, screen, waitFor } from "./harness.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FetchQueryProvider } from "@jini-ai/ui/fetch-query";

import type { AdminFormDefinition as CoreForm, AdminFormSubmission as CoreSubmission } from "../../../core/ports/forms.js";
import { createMemoryFormsApi } from "../../adapters/memory.js";
import type { AdminFormDefinition, AdminFormSubmission } from "../../models.js";
import type { FormsEventsPort } from "../../ports.js";
import { FormSubmissionDetail } from "../components/FormSubmissionDetail.js";
import { useFormSubmissionDetail, type FormSubmissionDetailController } from "../hooks/use-form-submission-detail.hooks.js";
import { useFormSubmissions, useWiredFormSubmissions } from "../hooks/use-form-submissions.hooks.js";
import { useFormsList, useWiredFormsList } from "../hooks/use-forms-list.hooks.js";
import { FormsPortsContext } from "../hooks/FormsPorts.hooks.js";
import { fakeFormsCatalog } from '../../__tests__/fakes/forms-catalog.js';

afterEach(cleanup);
const t = (key: string) => key;
const wrapper = ({ children }: { children: ReactNode }) => <FetchQueryProvider>{children}</FetchQueryProvider>;
const storedForm = (id: string, overrides: Partial<CoreForm> = {}): CoreForm => ({ id, name: id, slug: id, status: "active",
  fields: [{ id: "name", label: "Name", type: "text", required: false }], notify: { enabled: false, recipients: [] },
  createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z", ...overrides });
const storedSubmission = (id: string): CoreSubmission => ({ id, formDefinitionId: "f1", data: { name: "Ada" }, sourceIp: "203.0.113.9", submittedAt: "2026-08-02T00:00:00.000Z" });
function deferred<T>() { let resolve!: (v: T) => void, reject!: (e: unknown) => void; const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; }

describe("FormSubmissionDetail rendering", () => {
  const submission = { id: "s1", formDefinitionId: "f1", sourceIp: "203.0.113.9", submittedAt: "2026-08-02T00:00:00.000Z",
    data: { cv: { mediaId: "m1", filename: "cv.pdf" }, photo: { mediaId: "m2", filename: "me.png" }, name: "Ada" } } as unknown as AdminFormSubmission;
  const hook = (overrides: Partial<FormSubmissionDetailController>) => () => ({ submission: null, error: null, confirmOpen: false, deleting: false,
    requestDelete: vi.fn(), cancelDelete: vi.fn(), confirmDelete: vi.fn(async () => {}), fileUrl: () => null, ...overrides });
  const props = { formId: "f1", submissionId: "s1", onBack: vi.fn(), onDeleted: vi.fn(), t };

  it('permanent mail failure is visible on submission detail with an actionable message', () => {
    const failed = { ...submission, notificationDelivery: { failed: 1, pending: 0 } };
    render(<FormSubmissionDetail {...props} useFormSubmissionDetailHook={hook({ submission: failed })} />);
    expect(screen.getByRole('alert').textContent).toContain('Email notification failed');
    expect(screen.getByRole('alert').textContent).toContain('email provider settings');
  });

  it("shows the stored invalid classification and field errors on a later detail read", () => {
    const invalid = { ...submission, validation: { status: "invalid" as const, fieldErrors: [{ field: "email", reason: "required" }] } };
    render(<FormSubmissionDetail {...props} useFormSubmissionDetailHook={hook({ submission: invalid })} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Imported for review");
    expect(screen.getByRole("alert")).toHaveTextContent("email: required");
  });

  it("marks unavailable historical schema and consent explicitly", () => {
    render(<FormSubmissionDetail {...props} useFormSubmissionDetailHook={hook({submission})} />);
    expect(screen.getByText("original schema/consent unavailable")).toBeVisible();
    expect(screen.getByText("validation unknown")).toBeVisible();
  });

  it("shows original consent after the answers and keeps the schema hash closed", async () => {
    const evidence={version:1 as const,fields:[{id:'name',label:'Original name',type:'text' as const,required:false}],consent:[{fieldId:'accept',wording:'Exact consent',helpText:'Original help'}],schemaHash:'a'.repeat(64),capturedAt:'now',source:'native' as const};
    render(<FormSubmissionDetail {...props} useFormSubmissionDetailHook={hook({submission:{...submission,evidence}})} />);
    expect(screen.getByText('Original name')).toBeVisible();
    expect(screen.getByText('Exact consent — Original help')).toBeVisible();
    const hash = screen.getByText('a'.repeat(64));
    expect(hash).not.toBeVisible();
    expect(screen.getByRole('table').compareDocumentPosition(hash) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(screen.getByText('Technical details'));
    expect(hash).toBeVisible();
    expect(screen.queryByText('original schema/consent unavailable')).toBeNull();
  });

  it("shows consent wording alone when the captured consent carried no help text", () => {
    const evidence={version:1 as const,fields:[],consent:[{fieldId:'accept',wording:'Bare consent'},{fieldId:'news',wording:'Newsletter',helpText:''}],schemaHash:'b'.repeat(64),capturedAt:'now',source:'native' as const};
    render(<FormSubmissionDetail {...props} useFormSubmissionDetailHook={hook({submission:{...submission,evidence}})} />);
    expect(screen.getByText('Bare consent').textContent).toBe('Bare consent');
    expect(screen.getByText('Newsletter').textContent).toBe('Newsletter');
  });

  it("keeps delete disabled while the selected submission is being moved to trash", async () => {
    const user = userEvent.setup();
    const requestDelete = vi.fn();
    const onBack = vi.fn();
    const view = render(<FormSubmissionDetail {...props} onBack={onBack}
      useFormSubmissionDetailHook={hook({ submission, deleting: true, requestDelete })} />);
    const remove = screen.getByRole("button", { name: "Delete submission" });
    expect(remove).toBeDisabled();
    await user.click(remove);
    expect(requestDelete.mock.calls).toEqual([]);
    view.rerender(<FormSubmissionDetail {...props} onBack={onBack}
      useFormSubmissionDetailHook={hook({ submission, deleting: false, requestDelete })} />);
    await user.click(remove);
    expect(requestDelete).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "click" }));
    await user.click(screen.getByRole("button", { name: "Back to submissions" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("shows only the load error while there is no submission", () => {
    render(<FormSubmissionDetail {...props} useFormSubmissionDetailHook={hook({ error: "failed to load submission" })} />);
    expect(screen.getByText("failed to load submission").closest("[role=alert]")).toHaveClass("notice", "error");
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("keeps the answers visible beside an error and links only files the host can serve", () => {
    const fileUrl = ({ mediaId }: { mediaId: string }) => (mediaId === "m1" ? `/media/${mediaId}/original` : null);
    render(<FormSubmissionDetail {...props} useFormSubmissionDetailHook={hook({ submission, error: "delete failed", fileUrl })} />);
    expect(screen.getByText("delete failed")).toHaveClass("notice", "error");
    expect(screen.getByRole("link", { name: "cv.pdf" })).toHaveAttribute("href", "/media/m1/original");
    expect(screen.getByRole("link", { name: "cv.pdf" })).toHaveAttribute("download", "cv.pdf");
    expect(screen.queryByRole("link", { name: "me.png" })).toBeNull();
    expect(screen.getByText("me.png")).toBeVisible();
    expect(screen.getByText("Ada")).toBeVisible();
  });
});

describe("useFormSubmissionDetail", () => {
  it("surfaces a failed submission read", async () => {
    const api = createMemoryFormsApi({}, { forms: [storedForm("f1")] });
    const { result } = renderHook(() => useFormSubmissionDetail({ port: api, trash: api.trash, formId: "f1", submissionId: "missing", onDeleted: vi.fn() }), { wrapper });
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.submission).toBeNull();
  });

  it("keeps the submission when Trash rejects with a non-Error value", async () => {
    const api = createMemoryFormsApi({}, { forms: [storedForm("f1")], submissions: [storedSubmission("s1")] });
    const onDeleted = vi.fn();
    const trash = { trash: async () => { throw "offline"; } };
    const { result } = renderHook(() => useFormSubmissionDetail({ port: api, trash, formId: "f1", submissionId: "s1", onDeleted }), { wrapper });
    await waitFor(() => expect(result.current.submission).not.toBeNull());
    act(() => result.current.requestDelete());
    await act(async () => { await result.current.confirmDelete(); });
    expect(onDeleted).not.toHaveBeenCalled();
    expect(result.current.confirmOpen).toBe(false);
  });

  it("resolves file download URLs through the port when it offers them, and none otherwise", async () => {
    const api = createMemoryFormsApi({}, { forms: [storedForm("f1")], submissions: [storedSubmission("s1")] });
    const plain = renderHook(() => useFormSubmissionDetail({ port: api, trash: api.trash, formId: "f1", submissionId: "s1", onDeleted: vi.fn() }), { wrapper });
    expect(plain.result.current.fileUrl({ mediaId: "m1" })).toBeNull();
    const withFiles = { ...api, submissionFileUrl: ({ mediaId }: { mediaId: string }) => `/files/${mediaId}` };
    const served = renderHook(() => useFormSubmissionDetail({ port: withFiles, trash: api.trash, formId: "f1", submissionId: "s1", onDeleted: vi.fn() }), { wrapper });
    expect(served.result.current.fileUrl({ mediaId: "m1" })).toBe("/files/m1");
  });
});

describe("useFormSubmissions", () => {
  it("refreshes submissions after external trash and unsubscribes on unmount", async () => {
    const api = createMemoryFormsApi({}, { forms: [storedForm("f1")], submissions: [storedSubmission("s1")] });
    const listeners = new Set<() => void>();
    const events: FormsEventsPort = {
      subscribe({ onRefresh }) {
        listeners.add(onRefresh);
        return () => { listeners.delete(onRefresh); };
      },
    };
    const hostWrapper = ({ children }: { children: ReactNode }) => (
      <FetchQueryProvider>
        <FormsPortsContext.Provider value={{ formsApi: api, formsCatalog: fakeFormsCatalog(), formsTrash: api.trash, formsEvents: events }}>
          {children}
        </FormsPortsContext.Provider>
      </FetchQueryProvider>
    );
    const { result, unmount } = renderHook(() => useWiredFormSubmissions({ formId: "f1" }), { wrapper: hostWrapper });
    await waitFor(() => expect(result.current.submissions?.map(row => row.id)).toEqual(["s1"]));

    await api.trash.trash({ type: "form_submission", id: "s1" });
    act(() => { for (const notify of listeners) notify(); });
    await waitFor(() => expect(result.current.submissions).toEqual([]));

    expect(listeners.size).toBe(1);
    unmount();
    expect(listeners.size).toBe(0);
  });

  it("refreshes submissions and the forms list through the shell bus without a host events port", async () => {
    const api = createMemoryFormsApi({}, { forms: [storedForm("f1")], submissions: [storedSubmission("s1")] });
    const submissionsRead = vi.spyOn(api, "listFormSubmissions");
    const { result } = renderHook(() => ({
      submissions: useFormSubmissions({ formId: "f1", port: api }),
      list: useFormsList({ port: api, trash: api.trash, t }),
    }), { wrapper });
    await waitFor(() => expect(result.current.submissions.submissions?.map(row => row.id)).toEqual(["s1"]));
    expect(result.current.list.forms?.map(row => row.id)).toEqual(["f1"]);

    await api.trash.trash({ type: "form_submission", id: "s1" });
    await act(async () => publishContentRefresh({ resources: ["menus"] }));
    expect(submissionsRead).toHaveBeenCalledTimes(1);
    await act(async () => publishContentRefresh({ resources: ["forms"] }));
    await waitFor(() => expect(result.current.submissions.submissions).toEqual([]));

    await api.trash.trash({ type: "form", id: "f1" });
    await act(async () => publishContentRefresh());
    await waitFor(() => expect(result.current.list.forms).toEqual([]));
  });

  it("reports a failed first page", async () => {
    const api = createMemoryFormsApi({}, { forms: [storedForm("f1")] });
    api.listFormSubmissions = async () => { throw new AdminApiError({ message: "submissions offline", status: 503 }); };
    const { result } = renderHook(() => useFormSubmissions({ formId: "f1", port: api }), { wrapper });
    await waitFor(() => expect(result.current.error).toBe("submissions offline"));
    expect(result.current.submissions).toBeNull();
  });

  it("uses fallback copy for a non-Error page failure and drops a failure superseded by a reset", async () => {
    const api = createMemoryFormsApi({}, { forms: [storedForm("f1")], submissions: [storedSubmission("s1")] });
    const { result } = renderHook(() => useFormSubmissions({ formId: "f1", port: api }), { wrapper });
    await waitFor(() => expect(result.current.submissions).not.toBeNull());
    const first = vi.spyOn(api, "listFormSubmissions").mockImplementationOnce(async () => { throw "nope"; });
    await act(async () => { result.current.load("cursor-2"); });
    await waitFor(() => expect(result.current.error).toBe("failed to load submissions"));
    const late = deferred<never>();
    first.mockImplementationOnce(() => late.promise);
    act(() => { result.current.load("cursor-3"); });
    act(() => { result.current.load(); });
    await act(async () => { late.reject(new Error("stale failure")); });
    expect(result.current.error).toBeNull();
  });
});

describe("useFormsList row locks", () => {
  function mountList(api = createMemoryFormsApi({}, { forms: [storedForm("a"), storedForm("b", { updatedAt: "2026-07-01T00:00:00.000Z" })] }), trash = api.trash) {
    return renderHook(() => useFormsList({ port: api, trash, t }), { wrapper });
  }
  const byId = (rows: AdminFormDefinition[] | null, id: string) => rows!.find(f => f.id === id)!;

  it("keeps the other row's lock when a same-tick toggle finishes first, then releases it", async () => {
    const api = createMemoryFormsApi({}, { forms: [storedForm("a"), storedForm("b")] });
    const trashGate = deferred<{ ok: true; version: number | null }>();
    const { result } = mountList(api, { trash: () => trashGate.promise });
    await waitFor(() => expect(result.current.forms).not.toBeNull());
    act(() => result.current.setPendingDelete(byId(result.current.forms, "b")));
    let toggled!: Promise<void>, removed!: Promise<void>;
    act(() => { toggled = result.current.toggleStatus(byId(result.current.forms, "a")); removed = result.current.removeForm(); });
    await act(async () => { await toggled; });
    expect(result.current.rowSavingId).toBe("b");
    await act(async () => { trashGate.resolve({ ok: true, version: 1 }); await removed; });
    expect(result.current.rowSavingId).toBeNull();
  });

  it("keeps a toggle's lock when a same-tick delete finishes first", async () => {
    const api = createMemoryFormsApi({}, { forms: [storedForm("a"), storedForm("b")] });
    const updateGate = deferred<void>();
    const update = api.updateFormDefinition.bind(api);
    api.updateFormDefinition = async (...args) => { await updateGate.promise; return update(...args); };
    const { result } = mountList(api);
    await waitFor(() => expect(result.current.forms).not.toBeNull());
    act(() => result.current.setPendingDelete(byId(result.current.forms, "b")));
    let toggled!: Promise<void>, removed!: Promise<void>;
    act(() => { removed = result.current.removeForm(); toggled = result.current.toggleStatus(byId(result.current.forms, "a")); });
    await act(async () => { await removed; });
    expect(result.current.rowSavingId).toBe("a");
    await act(async () => { updateGate.resolve(); await toggled; });
    expect(result.current.rowSavingId).toBeNull();
  });

  it("closes the delete dialog and reports the fallback when Trash rejects with a non-Error value", async () => {
    const { result } = mountList(undefined, { trash: async () => { throw "offline"; } });
    await waitFor(() => expect(result.current.forms).not.toBeNull());
    act(() => result.current.setPendingDelete(byId(result.current.forms, "a")));
    await act(async () => { await result.current.removeForm(); });
    expect(result.current.pendingDelete).toBeNull();
    expect(result.current.forms!.map(f => f.id)).toContain("a");
  });

  it("refreshes the wired list when the host's forms events fire", async () => {
    const api = createMemoryFormsApi({}, { forms: [storedForm("a")] });
    let refresh!: () => void;
    const events: FormsEventsPort = { subscribe: ({ onRefresh }) => { refresh = onRefresh; return () => {}; } };
    const list = vi.spyOn(api, "listFormDefinitions");
    const hostWrapper = ({ children }: { children: ReactNode }) => <FetchQueryProvider><FormsPortsContext.Provider value={{ formsApi: api, formsCatalog: fakeFormsCatalog(), formsTrash: api.trash, formsEvents: events }}>{children}</FormsPortsContext.Provider></FetchQueryProvider>;
    const { result } = renderHook(() => useWiredFormsList(), { wrapper: hostWrapper });
    await waitFor(() => expect(result.current.forms).not.toBeNull());
    await act(async () => { refresh(); });
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });
});
