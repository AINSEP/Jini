import { webcrypto } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import express from "express";
import { sqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { createFormSubmitHandler } from "../express/handler.js";
import { assertCurrentFormSchema } from "../stale-form.js";
import { formDefinitionRepoFor, createFormsTables } from "../sql/index.js";
import { tables } from "./support/forms-tables.fixture.js";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { onTestFinished, test } from "vitest";
import { renderHtmlFormBody } from "../html-render.js";
import { repopulateFormRetryHtml } from "../html/retry-draft.js";
import { injectFormSubmissionResultIntoHtml } from "../result-html.js";

const draft = "\nمرحبا 🐬 <&";
const fields = [{ id: "note", type: "textarea" as const, label: "Note", required: false, default: draft }];
const markup = { successClass: "success", errorClass: "error", fieldErrorClass: "field-error",
  hooks: { form: "data-form", success: "data-success", error: "data-error" } };
const feedback = { validationMessages: () => [], validationSummary: "Check fields", tooFast: "Wait",
  rateLimited: () => "Retry later", error: "Try again" };

function readNote(html: string) {
  return JSDOM.fragment(html).querySelector("textarea")?.value;
}

test("a builder textarea opens with the complete multiline default", () => {
  assert.equal(readNote(renderHtmlFormBody({ fields, hooks: { field: "data-field" } })), draft);
});

test("an authored textarea keeps a leading blank line on schema retry", () => {
  assert.equal(readNote(repopulateFormRetryHtml({ fields, html: '<textarea name="note">old</textarea>' })), draft);
});

test("a native validation redirect keeps the first blank line of a posted message", () => {
  const html = '<form data-form-slug="contact"><textarea name="note"></textarea></form>';
  const result = { kind: "validation" as const, slug: "contact", fieldErrors: [], values: { note: draft.replace("\n", "\r\n") } };
  assert.equal(readNote(injectFormSubmissionResultIntoHtml({ html, result, markup, feedback })), draft);
});

test("an answer removed from the current schema remains fully copyable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "form-retry-"));
  const db = new Database(join(dir, "site.db"));
  onTestFinished(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const kernel = sqliteKernel({ source: db });
  await createFormsTables({ kernel, tables });
  const definitionRepo = formDefinitionRepoFor({ kernel, tables });
  const createdAt = "2000-02-29T00:00:00Z";
  const workspaceId = "site";
  await definitionRepo.create({ id: "form", slug: "contact", name: "Contact", workspaceId, fields,
    notify: { enabled: false, recipients: [] }, createdAt, updatedAt: createdAt, version: 2, status: "active" });
  const app = express();
  app.post("/:slug", express.urlencoded({ extended: false }), createFormSubmitHandler({
    workspaceId, definitionRepo, resolveClientIp: req => req.socket.remoteAddress!, isHttpsRequest: req => req.secure,
    targetRefusalReason: () => "Direct retry only",
    resultCodec: { flashCookieName: "draft", encodeFlashCookie: JSON.stringify, clearResultQueryParams: params => params.delete("status"),
      encodeResultQuery: result => new URLSearchParams({ status: result.kind }) },
    submit: async ({ input }) => {
      const definition = await definitionRepo.findBySlug(input);
      assert.ok(definition);
      await assertCurrentFormSchema({ definition, original: definition, crypto: webcrypto, body: input.body });
      throw new Error("Expected schema change");
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const post = request({ method: "POST", host: "127.0.0.1", port: address.port, path: "/contact",
      headers: { Accept: "text/html", "Content-Type": "application/x-www-form-urlencoded" } });
    const response = once(post, "response");
    post.end(new URLSearchParams({ removed: draft, _schemaHash: "old" }).toString());
    const [res] = await response;
    assert.equal(res.statusCode, 409);
    let html = "";
    for await (const chunk of res.setEncoding("utf8")) html += chunk;
    assert.equal(JSDOM.fragment(html).querySelector("pre")?.textContent, draft);
  } finally {
    server.close();
  }
});
