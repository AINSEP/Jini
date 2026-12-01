import assert from "node:assert/strict";
import type { Request, Response } from "express";
import { test } from "vitest";
import { sendFormTransportFailure, type FormTransportFailureResultDeps } from "../index.js";
import { clearFormSubmissionResultQueryParams, encodeFormSubmissionResultQuery } from "../../result-query.js";

const keys = { slug: "form", status: "form_status", errors: "form_errors", retryAfter: "form_retry_after" };
const deps: FormTransportFailureResultDeps = {
  resultCodec: {
    encodeResultQuery: result => encodeFormSubmissionResultQuery({ result, keys }),
    clearResultQueryParams: params => clearFormSubmissionResultQueryParams({ params, keys }),
    encodeFlashCookie: () => { throw new Error("Transport refusals must not flash unparsed answers."); },
    flashCookieName: "form_flash",
  },
  targetRefusalReason: target => target.startsWith("//") || target.startsWith("/admin") ? "unsafe target" : null,
};

function respond({ failure, accept, referer, copy, params = { slug: "contact" } }: {
  failure: "malformed" | "too-large"; accept?: string; referer?: string;
  copy?: { malformed: string; "too-large": string };
  params?: Request["params"];
}) {
  const sent: { headers: Record<string, string>; status?: number; json?: unknown; redirect?: unknown } = { headers: {} };
  const headers: Record<string, string | undefined> = { host: "site.example", accept, referer };
  const req = {
    params, protocol: "https", get: (name: string) => headers[name],
    // Even a partially decoded body must stay out of the retry URL, cookies and telemetry.
    get body(): never { throw new Error("Transport refusals must not read the body."); },
  } as unknown as Request;
  const res = {
    set(name: string, value: string) { sent.headers[name] = value; return this; },
    status(status: number) { sent.status = status; return this; },
    json(json: unknown) { sent.json = json; return this; },
    redirect(status: number, location: string) { sent.redirect = { status, location }; return this; },
    cookie(): never { throw new Error("Transport refusals must not set cookies."); },
  } as unknown as Response;
  sendFormTransportFailure({ req, res, failure, deps }, copy ? { copy } : {});
  return sent;
}

for (const failure of ["malformed", "too-large"] as const) {
  test(`native ${failure} transport refusal uses the shared safe redirect without reading answers`, () => {
    const sent = respond({ failure, accept: "text/html,application/xhtml+xml", referer: "https://site.example/contact?keep=1&form_status=success&form=old&form_errors=old&form_retry_after=30" });
    assert.deepEqual(sent, { headers: { "Cache-Control": "no-store" },
      redirect: { status: 303, location: `/contact?keep=1&form=contact&form_status=${failure}` } });
  });
}

test("transport refusals retain API 400/413 semantics and fixed actionable copy", () => {
  for (const accept of [undefined, "*/*", "application/json"]) {
    assert.deepEqual(respond({ failure: "malformed", ...(accept ? { accept } : {}) }), {
      headers: { "Cache-Control": "no-store" }, status: 400,
      json: { code: "FORMS_TRANSPORT_MALFORMED", error: "Your form could not be read and has not been sent. Reload the page, enter your answers and select your files again, then submit." },
    });
    assert.deepEqual(respond({ failure: "too-large", ...(accept ? { accept } : {}) }), {
      headers: { "Cache-Control": "no-store" }, status: 413,
      json: { code: "FORMS_TRANSPORT_TOO_LARGE", error: "Your form is too large and has not been sent. Shorten your answers or choose fewer or smaller files, then submit again." },
    });
  }
});

test("native transport refusals reject unsafe return targets and fall back to the site root", () => {
  for (const referer of [undefined, "bad url", "https://other.example/contact", "https://site.example//other.example/path", "https://site.example/admin/settings"]) {
    const sent = respond({ failure: "malformed", accept: "text/html", ...(referer ? { referer } : {}) });
    assert.deepEqual(sent.redirect, { status: 303, location: "/?form=contact&form_status=malformed" });
  }
});

test("transport API copy can be localized by the host without exposing parser error details", () => {
  const sent = respond({ failure: "too-large", copy: { malformed: "Rechargez la page.", "too-large": "Réduisez la taille du formulaire, puis réessayez." } });
  assert.deepEqual(sent.json, { code: "FORMS_TRANSPORT_TOO_LARGE", error: "Réduisez la taille du formulaire, puis réessayez." });
  assert.equal(sent.status, 413);
});

test("a native transport refusal without a route slug encodes an empty form identifier", () => {
  const sent = respond({ failure: "malformed", params: {}, accept: "text/html", referer: "https://site.example/contact?keep=1&form=old" });
  assert.deepEqual(sent, {
    headers: { "Cache-Control": "no-store" },
    redirect: { status: 303, location: "/contact?keep=1&form=&form_status=malformed" },
  });
});
