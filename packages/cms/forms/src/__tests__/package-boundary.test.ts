import { expandManifest } from "../../../../../scripts/lib/exports-map.mjs";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  buildFormsRateLimitKey,
  createFormDefinition,
  isHoneypotTripped,
  registerFormNotifySubscriber,
  setFormDefinitionStatus,
  submitForm,
  updateFormDefinition,
  validateFieldDescriptors,
  validateSubmissionPayload,
} from "../index.js";

test("forms keeps its published root independent of the CMS forms entry", () => {
  const own = expandManifest(JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")), new URL("../../package.json", import.meta.url));
  const cms = expandManifest(JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")), new URL("../../../package.json", import.meta.url));
  const changelog = readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8");
  expect(own.name).toBe("@jini-ai/cms-forms");
  // The version is read, not pinned: every release bump must ship with its own CHANGELOG heading,
  // so the newest released heading is the version the package claims.
  const newest = changelog.match(/^## (\d+\.\d+\.\d+)\b/m)?.[1] ?? "";
  const [base = "", prerelease] = String(own.version).split("-", 2);
  if (prerelease === undefined) expect(newest).toBe(own.version);
  // Manual `-next.N` prerelease bumps (fc0b3d9f8b) write no CHANGELOG heading in any package, so
  // there the newest heading is the last stable release, which must precede the prerelease's base.
  else expect(newest.split(".").map(Number).reduce((order, part, index) => order || Math.sign(part - Number(base.split(".")[index])), 0)).toBe(-1);
  // Publishable since 809ed6d1; publish-pending/publish-all skip private packages.
  expect(own).not.toHaveProperty("private");
  expect(own.publishConfig).toEqual({ access: "public", registry: "https://registry.npmjs.org" });
  expect(own.exports["."]).toEqual({
    types: "./dist/index.d.ts",
    import: "./dist/index.js",
    default: "./dist/index.js",
  });
  expect(cms.name).toBe("@jini-ai/cms");
  expect(cms.exports["./forms"]).toEqual({
    types: "./dist/forms/index.d.ts",
    import: "./dist/forms/index.js",
    default: "./dist/forms/index.js",
  });
  expect(own.sideEffects).toBe(false);
});

test("the root entry exposes validators, services and the rate-limit key", () => {
  expect(validateFieldDescriptors({ fields: [{ id: "name", label: "Name", type: "text", required: true }] })).toEqual({ valid: true });
  expect(buildFormsRateLimitKey({ sourceIp: "source", formDefinitionId: "form" })).toBe("source:form");
  expect(isHoneypotTripped({ hp: "bot" })).toBe(true);
  for (const service of [validateSubmissionPayload, createFormDefinition, updateFormDefinition, setFormDefinitionStatus, submitForm, registerFormNotifySubscriber]) {
    expect(typeof service).toBe("function");
  }
});
