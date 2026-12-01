import { describe, expect, it } from "vitest";
import { failures, policy } from "./agents-port.typecheck.js";

describe("chat model identity and selection bindings", () => {
  it.each([
    { id: "vendor/auto", kind: "routing-mode" },
    { id: "vendor/sonnet", kind: "alias" },
    { id: "vendor/model-v2", kind: "concrete" },
  ] as const)("classifies $id as $kind through the policy port", ({ id, kind }) => {
    expect(policy.modelIdentityKind({ id })).toBe(kind);
  });

  it("preserves resolved aliases, concrete choices and a hidden default in the model picker", () => {
    expect(policy.concreteModelOptions({
      supportsConcreteModelSelection: true,
      defaultModelResolution: { status: "resolved", id: "vendor/model-v3" },
      models: [
        { id: "auto", label: "Automatic", identityKind: "routing-mode" },
        { id: "sonnet", label: "Alias choice", identityKind: "alias", resolvedId: "vendor/model-v2" },
        { id: "vendor/model-v2", label: "Duplicate choice" },
        { id: "vendor/model-v1", label: "Earlier model" },
      ],
    })).toEqual([
      { id: "vendor/model-v3", label: "vendor/model-v3", identityKind: "concrete" },
      { id: "vendor/model-v2", label: "Alias choice", identityKind: "concrete", resolvedId: "vendor/model-v2" },
      { id: "vendor/model-v1", label: "Earlier model", identityKind: "concrete" },
    ]);
  });

  it("honors a runtime that disables concrete model selection", () => {
    expect(policy.concreteModelOptions({
      supportsConcreteModelSelection: false,
      models: [{ id: "vendor/model-v1", label: "Available model" }],
      defaultModelResolution: { status: "resolved", id: "vendor/model-v2" },
    })).toEqual([]);
  });
});

describe("chat reasoning policy bindings", () => {
  it("narrows reasoning to the selected model while preserving the runtime default", () => {
    expect(policy.modelReasoningOptions({
      agent: { reasoningOptions: [
        { id: "default", label: "Runtime default" },
        { id: "high", label: "Global high" },
        { id: "low", label: "Global low" },
      ] },
      model: { reasoning: [{ id: "medium", label: "Model medium" }, { id: "high", label: "Model high" }] },
    })).toEqual([
      { id: "default", label: "Runtime default" },
      { id: "medium", label: "Model medium" },
      { id: "high", label: "Model high" },
    ]);
  });

  it("omits a separate reasoning selector when effort is encoded in model ids", () => {
    expect(policy.modelReasoningOptions({ agent: {
      reasoningOptions: [{ id: "default", label: "Default" }],
      reasoningInModelId: { levels: [{ id: "high", label: "High" }] },
    } })).toEqual([]);
  });
});

describe("chat native tool policy bindings", () => {
  it("returns a capability-specific refusal when the runtime cannot enforce an OFF switch", () => {
    expect(policy.assessNativeToolPolicy({
      def: { name: "Limited CLI", supportsNativeToolAccess: false },
      policy: { nativeCapabilities: { userMcp: false } },
    })).toBe("Limited CLI can't run with 'Your MCP servers' off. Turn it on in gear → More settings → Agent permissions, or choose an available agent that supports these limits.");
  });

  it("allows a runtime that can enforce the requested native tool limits", () => {
    expect(policy.assessNativeToolPolicy({
      def: { name: "Policy-aware CLI", supportsNativeToolAccess: true },
      policy: { nativeToolAccess: false, nativeCapabilities: { shell: false } },
    })).toBeNull();
  });
});

describe("chat service failure bindings", () => {
  it.each([
    { text: "HTTP 401: credential expired", code: "AGENT_AUTH_REQUIRED" },
    { text: "HTTP 429: too many requests", code: "RATE_LIMITED" },
    { text: "HTTP 503: service unavailable", code: "UPSTREAM_UNAVAILABLE" },
    { text: "process exited with code 429", code: null },
  ] as const)("classifies saved failure '$text' as $code", ({ text, code }) => {
    expect(failures.classifyServiceFailure({ text })).toBe(code);
  });

  it("formats a startup failure with the default notice when options are omitted", () => {
    expect(failures.startupFailureMessage({ stage: "session binding", error: new Error("pipe closed") }))
      .toBe("The assistant could not start. Correct the reported cause, then send again.\nStartup stage: session binding\nCause: pipe closed");
  });

  it("forwards the caller notice and exact secrets when formatting a startup failure", () => {
    expect(failures.startupFailureMessage(
      { stage: "launch acknowledgement", error: new Error("response lost for opaque-credential-7319") },
      { notice: "The attempt may still be running.", exactSecrets: ["opaque-credential-7319"] },
    )).toBe("The attempt may still be running.\nStartup stage: launch acknowledgement\nCause: response lost for [REDACTED:exact_secret]");
  });
});
