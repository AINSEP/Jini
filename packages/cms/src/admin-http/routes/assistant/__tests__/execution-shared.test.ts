import assert from "node:assert/strict";
import { test } from "vitest";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";

import { readProbeRequestFields, supportedProtocolOrReject } from "../execution-shared.js";

test("optional string parsing preserves strings verbatim, even empty strings", () => {
  for (const value of ["https://provider.example/v2", "", "  azure  "]) {
    const parsed = readProbeRequestFields({ rawBody: { protocol: value, baseUrl: value, apiKey: value, apiVersion: value } });
    assert.deepEqual(parsed, {
      protocol: value, baseUrl: value, typedKey: value, apiVersion: value,
      useStoredCredential: false, useAdminStoredCredential: false,
    });
  }
});

test("non-string optional fields return the supplied fallback without coercing input", () => {
  for (const value of [undefined, null, false, true, 0, 17, {}, [], ["openai"], new String("openai")]) {
    assert.deepEqual(readProbeRequestFields({ rawBody: { protocol: value, baseUrl: value, apiKey: value, apiVersion: value } }), {
      protocol: "", baseUrl: "", typedKey: "", apiVersion: undefined,
      useStoredCredential: false, useAdminStoredCredential: false,
    });
  }
});

test("all four execution protocols are accepted", () => {
  for (const protocol of ["anthropic", "openai", "azure", "google"]) {
    assert.equal(supportedProtocolOrReject({ protocol }), protocol);
  }
});

test("unsupported, differently-cased and padded protocols get the exact validation response", () => {
  for (const protocol of ["", "ollama", "OpenAI", "openai ", " azure", "google|azure"]) {
    assert.throws(() => supportedProtocolOrReject({ protocol }), (error: unknown) => {
      assert.ok(error instanceof RouteRefusalError);
      assert.deepEqual(error.response, { status: 400, body: {
        error: "protocol must be one of anthropic|openai|azure|google", code: "VALIDATION_ERROR",
      } });
      return true;
    });
  }
});
