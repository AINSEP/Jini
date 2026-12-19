import { jsonRoute } from "@jini-ai/core/contracts/server";
import { describe, expect, it } from "vitest";

import { THEME_DUPLICATE_ERROR_STATUS, themeDuplicateRoute, type ThemeDuplicateRefusalCode, type ThemeDuplicateRouteDeps } from "../duplicate.js";
import { PRINCIPAL, raw, recordingAuthorize, refusalOf, signal, WORKSPACE_ID } from "./helpers.js";

/** A host refusal the injected recognizer reads the code off. */
class FakeDuplicateError extends Error {
  constructor(readonly code: ThemeDuplicateRefusalCode) { super(`refused ${code}`); }
}

function makeDeps(order: string[] = [], overrides: Partial<ThemeDuplicateRouteDeps> = {}): ThemeDuplicateRouteDeps {
  return {
    workspaceId: WORKSPACE_ID,
    duplicateTheme: (required, optional) => {
      order.push(`duplicate:${JSON.stringify({ ...required, ...optional })}`);
      return { result: { id: "copy", name: required.newName, tier: "static", sourceThemeId: required.sourceThemeId, files: 7 }, theme: { status: "valid", errors: [] } };
    },
    refreshThemePreviews: () => { order.push("refresh"); },
    catalogThemeIds: () => { order.push("catalog"); return ["src", "copy"]; },
    duplicateThemeErrorCode: ({ err }) => (err instanceof FakeDuplicateError ? err.code : undefined),
    ...overrides,
  };
}

describe("themeDuplicateRoute", () => {
  it("keeps the method, path, 201 and no body cap", () => {
    expect(themeDuplicateRoute.method).toBe("post");
    expect(themeDuplicateRoute.path).toBe("/api/admin/v1/workspaces/:workspaceId/themes/:themeId/duplicate");
    expect(themeDuplicateRoute.successStatus).toBe(201);
    expect(themeDuplicateRoute.maxBodyBytes).toBeUndefined();
  });

  it("parses the source id, stringifies newName and keeps only a non-empty string newId", () => {
    expect(themeDuplicateRoute.parse(raw({ themeId: "src" }, { newName: "Copy", newId: "my-id" }))).toEqual({ ok: true, value: { sourceThemeId: "src", newName: "Copy", newId: "my-id", mode: "full" } });
    expect(themeDuplicateRoute.parse(raw({ themeId: "src" }, { newName: 123, newId: 42 }))).toEqual({ ok: true, value: { sourceThemeId: "src", newName: "123", newId: undefined, mode: "full" } });
    for (const body of [undefined, null, [], { newName: null, newId: "" }]) {
      expect(themeDuplicateRoute.parse(raw({}, body))).toEqual({ ok: true, value: { sourceThemeId: "", newName: "", newId: undefined, mode: "full" } });
    }
  });

  it("keeps structure-only and refuses an unknown mode with the accepted names", () => {
    expect(themeDuplicateRoute.parse(raw({ themeId: "src" }, { newName: "Copy", mode: "structure-only" }))).toEqual({ ok: true, value: { sourceThemeId: "src", newName: "Copy", newId: undefined, mode: "structure-only" } });
    expect(themeDuplicateRoute.parse(raw({ themeId: "src" }, { newName: "Copy", mode: "styles-only" }))).toEqual({ ok: false, error: { code: "BAD_REQUEST", message: "mode must be 'full' or 'structure-only'" } });
    expect(themeDuplicateRoute.parse(raw({ themeId: "src" }, { newName: "Copy", mode: null }))).toEqual({ ok: false, error: { code: "BAD_REQUEST", message: "mode must be 'full' or 'structure-only'" } });
  });

  it("authorizes theme.edit on theme, duplicates, refreshes previews, then answers the copy and the catalogue", async () => {
    const { authorize, calls } = recordingAuthorize();
    const order: string[] = [];
    const input = { sourceThemeId: "src", newName: "Copy", newId: undefined, mode: "full" as const };
    const result = await themeDuplicateRoute.handle({ input, deps: makeDeps(order), context: PRINCIPAL, authorize }, { signal });
    expect(calls).toEqual([{ permission: "theme.edit", entityType: "theme" }]);
    expect(order).toEqual([`duplicate:${JSON.stringify({ sourceThemeId: "src", newName: "Copy", mode: "full" })}`, "refresh", "catalog"]);
    expect(result).toEqual({ ok: true, value: {
      theme: { id: "copy", name: "Copy", tier: "static", status: "valid", errors: [] }, sourceThemeId: "src", files: 7, availableThemeIds: ["src", "copy"],
    } });
  });

  it("refuses structure-only for a legacy host before copying or refreshing", async () => {
    const { authorize, calls } = recordingAuthorize();
    const order: string[] = [];
    const input = { sourceThemeId: "src", newName: "Copy", newId: undefined, mode: "structure-only" as const };
    const answer = await refusalOf(() => themeDuplicateRoute.handle({ input, deps: makeDeps(order), context: PRINCIPAL, authorize }, { signal }));
    expect(calls).toEqual([{ permission: "theme.edit", entityType: "theme" }]);
    expect(order).toEqual([]);
    expect(answer).toEqual({ status: 400, body: {
      code: "THEME_DUPLICATE_MODE_UNSUPPORTED",
      error: "This host cannot duplicate theme structure without styles. Choose 'full' or configure a service that supports 'structure-only'.",
    } });
  });

  it("forwards structure-only to a supporting service and returns the unstyled copy", async () => {
    const order: string[] = [];
    const { authorize, calls } = recordingAuthorize();
    const files = new Map([
      ["templates/index.html", "<main>Content</main>"],
      ["styles/main.css", "main { color: red; }"],
      ["tokens.json", "{}"],
    ]);
    const copies = new Map<string, Map<string, string>>();
    const deps = makeDeps(order, {
      supportsStructureOnly: true,
      duplicateTheme: (required, optional) => {
        order.push(`duplicate:${JSON.stringify({ ...required, ...optional })}`);
        const copy = optional.mode === "structure-only"
          ? new Map([...files].filter(([path]) => path.startsWith("templates/")))
          : new Map(files);
        copies.set("copy", copy);
        return { result: { id: "copy", name: required.newName, tier: "static", sourceThemeId: required.sourceThemeId, files: copy.size }, theme: { status: "unstyled", errors: [] } };
      },
    });
    const result = await themeDuplicateRoute.handle({ input: { sourceThemeId: "src", newName: "Copy", newId: undefined, mode: "structure-only" }, deps, context: PRINCIPAL, authorize }, { signal });
    expect(calls).toEqual([{ permission: "theme.edit", entityType: "theme" }]);
    expect(order).toEqual([`duplicate:${JSON.stringify({ sourceThemeId: "src", newName: "Copy", mode: "structure-only" })}`, "refresh", "catalog"]);
    expect(copies.get("copy")).toEqual(new Map([["templates/index.html", "<main>Content</main>"]]));
    expect(result).toEqual({ ok: true, value: {
      theme: { id: "copy", name: "Copy", tier: "static", status: "unstyled", errors: [] }, sourceThemeId: "src", files: 1, availableThemeIds: ["src", "copy"],
    } });
  });

  it("reports a copy discovery did not load as invalid with no errors", async () => {
    const deps = makeDeps([], { duplicateTheme: () => ({ result: { id: "c", name: "C", tier: "static", sourceThemeId: "s", files: 1 }, theme: undefined }) });
    const result = await themeDuplicateRoute.handle({ input: { sourceThemeId: "s", newName: "C", newId: "c", mode: "full" }, deps, context: PRINCIPAL, authorize: recordingAuthorize().authorize });
    expect(result.ok && result.value.theme).toEqual({ id: "c", name: "C", tier: "static", status: "invalid", errors: [] });
  });

  it.each(Object.entries(THEME_DUPLICATE_ERROR_STATUS))("maps refusal %s to its status with the refusal's own message, the existing code and no incident id", async (code, status) => {
    const deps = makeDeps([], { duplicateTheme: () => { throw new FakeDuplicateError(code as ThemeDuplicateRefusalCode); } });
    const answer = await refusalOf(() => themeDuplicateRoute.handle({ input: { sourceThemeId: "s", newName: "C", newId: undefined, mode: "full" }, deps, context: PRINCIPAL, authorize: recordingAuthorize().authorize }));
    expect(answer).toEqual({ status, body: { error: `refused ${code}`, code } });
    expect(JSON.stringify(answer)).not.toContain("ERR-");
  });

  it("pins the status table", () => {
    expect(THEME_DUPLICATE_ERROR_STATUS).toEqual({
      SOURCE_NOT_FOUND: 404, ID_TAKEN: 409, INVALID_NAME: 400, INVALID_ID: 400, SOURCE_NOT_COPYABLE: 400, SYMLINK: 400, TOO_LARGE: 400, BAD_MANIFEST: 400,
    });
  });

  it("rethrows an unrecognized failure, including one from the preview refresh", async () => {
    const deps = makeDeps([], { refreshThemePreviews: () => { throw new Error("refresh failed"); } });
    await expect(themeDuplicateRoute.handle({ input: { sourceThemeId: "s", newName: "C", newId: undefined, mode: "full" }, deps, context: PRINCIPAL, authorize: recordingAuthorize().authorize })).rejects.toThrow("refresh failed");
  });

  it("copies nothing when authorization refuses, and fails closed without an authorizer", async () => {
    const order: string[] = [];
    const input = { sourceThemeId: "s", newName: "C", newId: undefined, mode: "full" as const };
    await expect(themeDuplicateRoute.handle({ input, deps: makeDeps(order), context: PRINCIPAL, authorize: recordingAuthorize(["theme.edit"]).authorize })).rejects.toThrow("denied");
    await expect(themeDuplicateRoute.handle({ input, deps: makeDeps(order), context: PRINCIPAL })).rejects.toThrow(/no authorizer/);
    expect(order).toEqual([]);
  });
});

it("retains a recognized host refusal's string detail and does not refresh the previews", async () => {
  const order: string[] = [];
  const deps = makeDeps(order, {
    duplicateTheme: () => { throw "Destination already taken."; },
    duplicateThemeErrorCode: ({ err }) => err === "Destination already taken." ? "ID_TAKEN" : undefined,
  });
  const answer = await refusalOf(() => themeDuplicateRoute.handle({
    input: { sourceThemeId: "src", newName: "Copy", newId: "taken", mode: "full" }, deps, authorize: recordingAuthorize().authorize, context: PRINCIPAL,
  }));
  expect(answer).toEqual({ status: 409, body: { error: "Destination already taken.", code: "ID_TAKEN" } });
  expect(JSON.stringify(answer)).not.toContain("ERR-");
  expect(order).toEqual([]);
});

function postDuplicate(body: unknown, order: string[]) {
  const route = jsonRoute({
    spec: {
      ...themeDuplicateRoute,
      ports: { authenticate: () => PRINCIPAL, authorize: () => {} },
    },
    deps: makeDeps(order, { supportsStructureOnly: true }),
    reportInternalError: () => { throw new Error("unexpected route failure"); },
  });
  return route.handler({
    request: new Request("http://example.test/api/admin/v1/workspaces/ws-1/themes/src/duplicate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: { workspaceId: WORKSPACE_ID, themeId: "src" },
  });
}

describe.each(["full", "structure-only"] as const)("theme duplication input validation (%s)", (mode) => {
  it.each([
    ["newName", { label: "Copy" }],
    ["newName", ["Copy"]],
    ["newId", { id: "copy" }],
    ["newId", ["copy"]],
  ])("refuses a structured %s before calling the service", async (field, value) => {
    const order: string[] = [];
    const response = await postDuplicate({ newName: "Copy", mode, [field]: value }, order);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: { code: "BAD_REQUEST", message: `${field} must be a scalar value` } });
    expect(order).toEqual([]);
  });

  it.each([[123, 42, "123"], [true, false, "true"], ["Copy", null, "Copy"]])(
    "retains scalar name %s and the derived id for %s",
    async (newName, newId, expectedName) => {
      const order: string[] = [];
      const response = await postDuplicate({ newName, newId, mode }, order);
      expect(response.status).toBe(201);
      expect(order).toEqual([`duplicate:${JSON.stringify({ sourceThemeId: "src", newName: expectedName, mode })}`, "refresh", "catalog"]);
    },
  );
});
