import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import * as contracts from "../credential-sets/contracts.js";
import { suggestCredentialWorksFor } from "../credential-sets/provider-matches.js";
import { VaultError } from "@jini-ai/core/contracts/vault";
test("retains published subpaths, installs HTML libraries, and keeps SQL and the source supervisor opt-in", () => {
    const root = new URL("../../../", import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
    expect(Object.keys(manifest.exports)).toEqual(["./mail/email-template-tool-registrations", "./secrets/root-key/reconcile", ".", "./fetch-with-timeout", "./asset-cache", "./secrets", "./secrets/credential-sets", "./secrets/root-key", "./secrets/credential-sets/contracts", "./testing/chromium", "./secrets/testing", "./http/multipart", "./http/guarded", "./http/public-image", "./mail", "./system", "./mail/senders", "./mail/email-template", "./mail/email-template-operations", "./mail/email-template-agent-tools", "./mail/smtp", "./mail/test-send", "./mail/feedback-setup", "./mail/use-readiness", "./mail/sql", "./fs/guarded-reader", "./fs/guarded-reader/windows", "./fs/durable-json", "./fs", "./object-store", "./net", "./fs/file-lock", "./image/png-encode", "./secrets/credential-token", "./secrets/legacy-owner", "./secrets/legacy-codecs", "./web", "./command", "./installer", "./process", "./open-browser", "./process/supervisor", "./toolchain", "./proxy-env", "./shell", "./child-environment", "./retention", "./object-store/site/setting", "./object-store/site/registry", "./retention/routes", "./web/tool-registrations", "./object-store/site/artifact-provider", "./secrets/root-key/decide", "./secrets/root-key/files", "./secrets/root-key/material", "./secrets/root-key/ordered-keyring", "./secrets/root-key/sources", "./secrets/root-key/ensure", "./secrets/root-key/site-keyring-copy", "./sandbox", "./sandbox/macos", "./sandbox/linux"]);
    for (const [subpath, source] of [["./testing/chromium", "chromium-fixture"], ["./asset-cache", "asset-cache"], ["./secrets", "secrets/index"], ["./secrets/credential-sets", "secrets/credential-sets/index"], ["./secrets/root-key", "secrets/root-key/decide"], ["./secrets/testing", "secrets/testing"], ["./http/multipart", "http/multipart.adapter"], ["./http/guarded", "http/guarded/index"], ["./http/public-image", "http/public-image"], ["./mail", "mail/index"], ["./system", "system"], ["./mail/senders", "mail/senders"], ["./mail/email-template", "mail/email-template"], ["./mail/email-template-operations", "mail/email-template-operations"], ["./mail/email-template-agent-tools", "mail/email-template-agent-tools"], ["./mail/smtp", "mail/smtp"], ["./mail/test-send", "mail/test-send"], ["./mail/feedback-setup", "mail/feedback-setup"], ["./mail/use-readiness", "mail/use-readiness"], ["./mail/sql", "mail/sql/index"], ["./fs/guarded-reader", "fs/guarded-reader"], ["./fs/guarded-reader/windows", "fs/guarded-reader-windows"], ["./fs/durable-json", "fs/durable-json"], ["./fs", "fs/index"], ["./object-store", "object-store/index"], ["./net", "net/index"], ["./fs/file-lock", "fs/file-lock"], ["./image/png-encode", "image/png-encode"], ["./secrets/credential-token", "secrets/credential-token"], ["./secrets/legacy-owner", "secrets/legacy-owner"], ["./secrets/legacy-codecs", "secrets/legacy-codecs"], ["./web", "web/index"], ["./command", "command"], ["./installer", "installer/index"], ["./process", "process"], ["./open-browser", "open-browser"], ["./process/supervisor", "process/supervisor"], ["./toolchain", "toolchain"], ["./proxy-env", "proxy-env"], ["./shell", "shell"], ["./child-environment", "child-environment"], ["./retention", "retention/index"], ["./object-store/site/setting", "object-store/site/setting"], ["./object-store/site/registry", "object-store/site/registry"], ["./retention/routes", "retention/routes"], ["./web/tool-registrations", "web/tool-registrations"], ["./object-store/site/artifact-provider", "object-store/site/artifact-provider"], ["./secrets/root-key/reconcile", "secrets/root-key/reconcile"], ["./mail/email-template-tool-registrations", "mail/email-template-tool-registrations"], ["./secrets/root-key/decide", "secrets/root-key/decide"], ["./secrets/root-key/files", "secrets/root-key/files"], ["./secrets/root-key/material", "secrets/root-key/material"], ["./secrets/root-key/ordered-keyring", "secrets/root-key/ordered-keyring"], ["./secrets/root-key/sources", "secrets/root-key/sources"], ["./secrets/root-key/ensure", "secrets/root-key/ensure"], ["./secrets/root-key/site-keyring-copy", "secrets/root-key/site-keyring-copy"], ["./sandbox", "sandbox/index"], ["./sandbox/macos", "sandbox/macos"], ["./sandbox/linux", "sandbox/linux"]]) {
        expect(manifest.exports[subpath!]).toEqual({ types: `./dist/${source}.d.ts`, import: `./dist/${source}.js`, default: `./dist/${source}.js` });
        expect(existsSync(fileURLToPath(new URL(`src/${source}.ts`, root)))).toBe(true);
        expect(manifest.jini.entries[subpath!]).toBe(subpath === "./secrets/credential-token" || subpath === "./system" || subpath === "./mail/senders" || subpath === "./mail/email-template-agent-tools" || subpath === "./web/tool-registrations" || subpath === "./object-store/site/artifact-provider" ? "universal" : "node");
    }
    // The web and email-template adapters now install their HTML parsing libraries as runtime dependencies.
    const htmlLibraries = {
        parse5: "8.1.1",
        "hast-util-from-parse5": "^8.0.3",
        "hast-util-to-mdast": "^10.1.2",
        "mdast-util-to-markdown": "2.1.2",
        "mdast-util-gfm-table": "2.0.0",
    };
    // The earlier dependency split still explains the Undici and Kysely assertions below:
    // 5e48b4f: undici is a production dependency — the default asset-cache dispatcher constructs it
    // with no optional-peer branch (README, docs/spec/api.spec.md); only the ./web HTML set stays opt-in.
    // kysely is likewise an opt-in peer: only the ./mail/sql repositories need it.
    // Assert the shape (which packages, which major), not an exact patch range that every dependency bump invalidates.
    expect(Object.keys(manifest.dependencies).sort()).toEqual(["@jini-ai/core", "undici", "sms-segments-calculator", ...Object.keys(htmlLibraries)].sort());
    expect(manifest.dependencies).toMatchObject(htmlLibraries);
    expect(manifest.dependencies["sms-segments-calculator"]).toBe("1.3.1");
    expect(manifest.dependencies["@jini-ai/core"]).toBe("workspace:^");
    expect(manifest.dependencies.undici).toMatch(/^\^7\./);
    expect(manifest.devDependencies.undici).toBe(manifest.dependencies.undici);
    expect(manifest.peerDependencies).toEqual({ kysely: "^0.29.6" });
    expect(manifest.peerDependenciesMeta).toEqual({ kysely: { optional: true } });
    // tsx only runs the supervisor from a source checkout, so apps are never offered it.
    expect(manifest.jini.optionalPeers.tsx).toBeUndefined();
    expect(manifest.devDependencies.tsx).toBe("^4.19.0");
    expect(manifest.devDependencies.kysely).toBe("^0.29.6");
});

test("vault contracts leaf is universal and leaves the moved runtime bindings to core", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
    expect(manifest.exports["./secrets/credential-sets/contracts"]).toEqual({
        types: "./dist/secrets/credential-sets/contracts.d.ts",
        import: "./dist/secrets/credential-sets/contracts.js",
        default: "./dist/secrets/credential-sets/contracts.js",
    });
    expect(manifest.jini.entries["./secrets/credential-sets/contracts"]).toBe("universal");
    // No shells: the vault values moved to core and this leaf no longer re-exports them.
    expect(Object.keys(contracts).sort()).toEqual(["suggestCredentialWorksFor"]);
    expect(contracts.suggestCredentialWorksFor).toBe(suggestCredentialWorksFor);
    for (const moved of ["VAULT_KINDS", "vaultGroupKey", "assertVaultReplacement", "VaultError"]) expect(moved in contracts, moved).toBe(false);
    const error = new VaultError({ code: "conflict" });
    expect(error).toBeInstanceOf(VaultError);
    expect(error.code).toBe("conflict");
    expect(error.message).toBe("Secrets vault: conflict");
});
