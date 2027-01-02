import { expect, test, vi } from "vitest";
import { applySaveFailure, PageBodyWriteError, writePage, type PageSavePlan } from "../page-editor-save.js";

type Row = { slug: string; status: "draft" | "published"; version: number; html: string };

/** A server holding one page: both writes compare versions, and every state a visitor could see is recorded. */
function pageServer({ refuseHtml, refuseMetadata }: { refuseHtml?: Error; refuseMetadata?: Error } = {}) {
  let row: Row = { slug: "page", status: "draft", version: 3, html: "<p>old</p>" };
  const live: string[] = [];
  const store = (next: Partial<Row>, expectedVersion: number | undefined) => {
    if (expectedVersion !== row.version) throw new Error(`stale ${expectedVersion}`);
    row = { ...row, ...next, version: row.version + 1 };
    if (row.status === "published") live.push(row.html);
    return { post: row };
  };
  const port = {
    updatePost: vi.fn(async ({ patch }: { patch: PageSavePlan["updatePostPayload"] }) => {
      if (refuseMetadata) throw refuseMetadata;
      return store({ slug: patch.slug, status: patch.status }, patch.expectedVersion);
    }),
    updatePageHtml: vi.fn(async ({ html, expectedVersion }: { html: string; expectedVersion?: number }) => {
      if (refuseHtml) throw refuseHtml;
      return store({ html }, expectedVersion);
    }),
  };
  return { port, live, current: () => row };
}

function publishPlan(extra: Partial<PageSavePlan> = {}): PageSavePlan {
  return { canSaveHtml: true, statusToWrite: "published", updatePostPayload: { title: "Title", slug: "page", status: "published", templateChoice: null, bodyJson: { type: "doc" }, expectedVersion: 3 }, ...extra };
}

test("publishing stores the HTML first, so the page is never live with its old body", async () => {
  const server = pageServer();
  const saved = await writePage({ port: server.port as never, pageId: "page", plan: publishPlan(), html: "<p>new</p>" });
  expect(server.live).toEqual(["<p>new</p>"]);
  expect(saved).toBe(server.current());
  expect(server.port.updatePageHtml).toHaveBeenCalledExactlyOnceWith({ id: "page", html: "<p>new</p>", expectedVersion: 3 });
  // The HTML write has already converted the row, so the document body it replaced is not sent back.
  expect(server.port.updatePost).toHaveBeenCalledExactlyOnceWith({ target: { id: "page" }, patch: { title: "Title", slug: "page", status: "published", templateChoice: null, expectedVersion: 4 } });
});

test("a refused HTML write leaves the page unpublished and reports the refusal itself", async () => {
  const refuseHtml = new Error("body refused");
  const server = pageServer({ refuseHtml });
  await expect(writePage({ port: server.port as never, pageId: "page", plan: publishPlan(), html: "<p>new</p>" })).rejects.toBe(refuseHtml);
  expect(server.port.updatePost).not.toHaveBeenCalled();
  expect(server.current()).toMatchObject({ status: "draft", version: 3 });
});

test("publishing a body the server already holds does not wait for an HTML write", async () => {
  const server = pageServer({ refuseHtml: new Error("may not author HTML") });
  await writePage({ port: server.port as never, pageId: "page", plan: publishPlan({ htmlUnchanged: true }), html: "<p>old</p>" }).catch(() => undefined);
  expect(server.live).toEqual(["<p>old</p>"]);
});

test("taking a page down writes the status first, so the new body is never live", async () => {
  const server = pageServer();
  server.port.updatePost.mockClear();
  await writePage({ port: server.port as never, pageId: "page", plan: { ...publishPlan(), statusToWrite: "draft", updatePostPayload: { ...publishPlan().updatePostPayload, status: "draft" } }, html: "<p>private</p>" });
  expect(server.port.updatePost.mock.invocationCallOrder[0]!).toBeLessThan(server.port.updatePageHtml.mock.invocationCallOrder[0]!);
  expect(server.live).toEqual([]);
});

function failureSetters() {
  return { setPage: vi.fn(), setSlug: vi.fn(), setStatus: vi.fn(), setSavedTemplateChoice: vi.fn(), setSavedHtml: vi.fn(), setSaveConflict: vi.fn(), setError: vi.fn() };
}

async function failedPublish({ isConflict }: { isConflict: boolean }) {
  const refuseMetadata = new Error("slug taken");
  const server = pageServer({ refuseMetadata });
  const e = await writePage({ port: server.port as never, pageId: "page", plan: publishPlan(), html: "<p>new</p>" }).catch((error: unknown) => error);
  expect(e).toBeInstanceOf(PageBodyWriteError);
  const setters = failureSetters();
  const pagePartialSaveMessage = vi.fn(() => "Content saved, not published");
  applySaveFailure({
    e, attemptedStatus: "published", form: { templateChoice: "x.html", html: "<p>new</p>" }, setters, t: ({ key }) => key, locale: "en",
    readVersionConflict: ({ error, attemptedStatus }) => (isConflict && error === refuseMetadata ? { attemptedStatus } : null),
    isUnexpectedServerFailure: () => false, pagePartialSaveMessage,
  });
  return { server, setters, pagePartialSaveMessage, refuseMetadata };
}

test("when only the publish step fails, the stored HTML is the new baseline and the rest stays unsaved", async () => {
  const { server, setters, pagePartialSaveMessage, refuseMetadata } = await failedPublish({ isConflict: false });
  expect(server.live).toEqual([]);
  expect(setters.setPage).toHaveBeenCalledExactlyOnceWith(server.current());
  expect(setters.setSavedHtml).toHaveBeenCalledExactlyOnceWith("<p>new</p>");
  for (const untouched of [setters.setSlug, setters.setStatus, setters.setSavedTemplateChoice, setters.setSaveConflict]) expect(untouched).not.toHaveBeenCalled();
  expect(pagePartialSaveMessage).toHaveBeenCalledWith({ t: expect.any(Function), locale: "en", reason: refuseMetadata, savedPart: "html" });
  expect(setters.setError).toHaveBeenCalledWith("Content saved, not published");
});

test("a version conflict on the publish step still opens the conflict banner", async () => {
  const { setters } = await failedPublish({ isConflict: true });
  expect(setters.setSaveConflict).toHaveBeenCalledExactlyOnceWith({ attemptedStatus: "published" });
  expect(setters.setError).not.toHaveBeenCalled();
});
