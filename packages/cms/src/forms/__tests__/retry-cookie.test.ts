import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import express from "express";
import { test } from "vitest";
import { FormSubmissionValidationError } from "../errors.js";
import { createFormSubmitHandler } from "../express/handler.js";
import { validateSubmissionPayload } from "../forms.js";
import { decodeFormFlashCookieValue, encodeFormFlashCookieValue } from "../result-flash.js";
import { clearFormSubmissionResultQueryParams, encodeFormSubmissionResultQuery } from "../result-query.js";
import { formDefinitionRepoFor } from "../sql/index.js";
import { describeEachDialect } from "./support/dialect-matrix.fixture.js";
import { tables } from "./support/forms-tables.fixture.js";

const keys = { slug: "slug", status: "status", errors: "errors", retryAfter: "retry" };
const resultCodec = {
  flashCookieName: "draft",
  encodeFlashCookie: (payload: { slug: string; values: Record<string, string> }) => encodeFormFlashCookieValue({ payload }),
  encodeResultQuery: (result: Parameters<typeof encodeFormSubmissionResultQuery>[0]["result"]) => encodeFormSubmissionResultQuery({ result, keys }),
  clearResultQueryParams: (params: URLSearchParams) => clearFormSubmissionResultQueryParams({ params, keys }),
};

describeEachDialect("native form retry", {
  tables: [tables.submissions, tables.definitions], make: kernel => formDefinitionRepoFor({ kernel, tables }),
}, make => {
  test("a validation redirect keeps earlier RTL answers within the browser cookie limit", async () => {
    const definitionRepo = make();
    const workspaceId = "site";
    const slug = "feedback";
    const fields = ["first", "next", "more", "last", "missing"].map(id => ({ id, label: id, type: "textarea" as const, required: true }));
    const createdAt = "2000-02-29T00:00:00Z";
    await definitionRepo.create({ id: slug, workspaceId, slug, fields, name: "Feedback", status: "active",
      version: 1, notify: { enabled: false, recipients: [] }, createdAt, updatedAt: createdAt });
    const app = express();
    app.post("/:slug", express.urlencoded({ extended: false }), createFormSubmitHandler({
      workspaceId, definitionRepo, resultCodec, resolveClientIp: req => req.socket.remoteAddress!,
      isHttpsRequest: req => req.secure, targetRefusalReason: target => target === "/" ? null : "Unknown page",
      submit: async ({ input }) => {
        const definition = await definitionRepo.findBySlug(input);
        assert.ok(definition);
        const validation = validateSubmissionPayload({ definition, body: input.body });
        assert.equal(validation.valid, false);
        throw new FormSubmissionValidationError({ message: "Required", fieldErrors: validation.fieldErrors });
      },
    }));
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address === "object");
      const post = request({ method: "POST", host: "127.0.0.1", port: address.port, path: "/" + slug,
        headers: { Accept: "text/html", "Content-Type": "application/x-www-form-urlencoded" } });
      const response = once(post, "response");
      const value = "س".repeat(300);
      post.end(new URLSearchParams({ first: value, next: value, more: value, last: value }).toString());
      const [res] = await response;
      res.resume();
      assert.equal(res.statusCode, 303);
      assert.match(res.headers.location, /status=validation/);
      const cookie = res.headers["set-cookie"][0].split(";")[0];
      assert.ok(cookie.length <= 4096, `browser would discard a ${cookie.length} byte cookie`);
      const raw = decodeURIComponent(cookie.slice("draft=".length));
      assert.deepEqual(decodeFormFlashCookieValue({ raw }), { slug, values: { first: value, next: value } });
    } finally {
      server.close();
    }
  });
});
