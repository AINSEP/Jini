import { describe, it, expect } from "vitest";
import { createShareFilePolicy, sharePathAlias, SHARED_PLUGIN_MEMORY, type ShareFilePolicyDeps } from "../share-file-policy.js";
import { SiteShareRefusal } from "../share-refusal.js";
import type { CredentialWarning } from "../credential-warnings.js";

/** A neutral host: one invented key shape, a tree check refusing `blocked` segments, depth 4. */
const KEY = /hostkey_[a-z0-9]{8}/g;
const deps: ShareFilePolicyDeps = {
  redactSecretShapes: ({ text }) => { const redactions = text.match(KEY)?.length ?? 0; return { text: text.replace(KEY, "[REDACTED:host_key]"), redactions }; },
  checkTreePath: ({ relPath }) => relPath.split("/").includes("blocked") ? `'${relPath}' is blocked` : null,
  maxPathSegments: 4,
};
const policy = createShareFilePolicy(deps);
const code = (expected: string) => (error: unknown) => error instanceof SiteShareRefusal && error.code === expected;

describe("share file policy host injection", () => {
  it("treats a path carrying an injected secret shape as secret, and an ordinary path as not", () => {
    expect(policy.secretSharePath({ path: "media/hostkey_abcdef12.txt" })).toBe(true);
    expect(policy.secretSharePath({ path: "media/photo.png" })).toBe(false);
    expect(policy.secretSharePath({ path: "config/.env" })).toBe(true);
  });
  it("surfaces the injected tree-path reason and enforces the injected depth limit", () => {
    expect(() => policy.validateSharePath({ path: "themes/blocked/a.css" })).toThrow("Share path 'themes/blocked/a.css' is unsafe: 'themes/blocked/a.css' is blocked");
    expect(() => policy.validateSharePath({ path: "a/b/c/d.txt" })).not.toThrow();
    expect(() => policy.validateSharePath({ path: "a/b/c/d/e.txt" })).toThrow(SiteShareRefusal);
  });
  it("records a credential warning through the injected redactor without refusing the file", () => {
    const credentialWarnings: CredentialWarning[] = [];
    expect(policy.requireShareSecretFree({ path: "notes/readme.txt", bytes: Buffer.from("token hostkey_abcdef12 here") }, { credentialWarnings })).toBe(true);
    expect(credentialWarnings.length).toBe(1);
  });
  it("claims aliases archive-wide and refuses a case alias", () => {
    const aliases = new Map<string, string>(), files = new Set<string>();
    policy.claimSharePath({ path: "pages/About.html", directory: false, aliases, files });
    expect(() => policy.claimSharePath({ path: "pages/about.html", directory: false, aliases, files })).toThrow(/aliases|collision/);
    expect(sharePathAlias({ path: "Straße" })).toBe(sharePathAlias({ path: "STRASSE" }));
  });
  it("excludes runtime trees and refuses suspicious parts", () => {
    expect(policy.excludedSharePath({ path: "uploads/chat-attachments/x.png" })).toBe(true);
    expect(() => policy.excludedSharePath({ path: "themes/.git/config" })).toThrow(SiteShareRefusal);
    expect(new RegExp(SHARED_PLUGIN_MEMORY).test("memory/notes")).toBe(true);
    let refused: unknown;
    try { policy.excludedSharePath({ path: "data.sqlite" }); } catch (error) { refused = error; }
    expect(code("UNSAFE_FILE")(refused)).toBe(true);
  });
});

it("keeps a normal export file and reports a credential filename at its portable path but not for media", () => {
  const credentialWarnings: CredentialWarning[] = [];
  const bytes = Buffer.from("plain fixture bytes");
  expect(policy.excludedSharePath({ path: "themes/studio/cover.css" })).toBe(false);
  expect(policy.requireShareSecretFree({ path: "settings/hostkey_abcdef12.txt", bytes }, { credentialWarnings, shownPath: "archive/config.txt" })).toBe(true);
  expect(policy.requireShareSecretFree({ path: "media/hostkey_abcdef12.txt", bytes }, { credentialWarnings })).toBe(true);
  expect(credentialWarnings).toEqual([{ path: "archive/config.txt", kind: "credential filename" }]);
});

it.each([
  { name: 'mcp.json', allowed: true, secret: false },
  { name: 'jini-credential-schemes.json', allowed: true, secret: false },
  { name: 'credential-label.txt', allowed: true, secret: false },
  { name: 'credential-label.txt', allowed: false, secret: true },
  { name: 'private.key', allowed: true, secret: true },
])('classifies installed package metadata $name (packageContent=$allowed)', ({ name, allowed, secret }) => {
  const root = `agent-plugins/ws/work/plugin/package/sha256/${'a'.repeat(64)}/`;
  expect(policy.secretSharePath({ path: root + name }, { packageContent: allowed })).toBe(secret);
  expect(policy.excludedSharePath({ path: root + name })).toBe(false);
});

it.each(['con.txt', 'dir/file.', 'dir/file ', 'dir/a%20b', 'dir/a:b', 'dir/a\\b', 'dir/a?b', 'dir/e\u0301.txt', 'dir/\uFF21.txt'])('refuses unportable spelling %s independently of tree policy', candidate => {
  expect(() => policy.validateSharePath({ path: candidate })).toThrow(expect.objectContaining({ name: 'SiteShareRefusal', code: 'UNSAFE_PATH', message: `Share path '${candidate}' is unsafe.` }));
});

it('claims explicit parents but refuses file ancestors and replacing a claimed directory with a file', () => {
  const aliases = new Map<string, string>();
  const files = new Set<string>();
  policy.claimSharePath({ path: 'pages', directory: true, aliases, files });
  policy.claimSharePath({ path: 'pages/a.html', directory: false, aliases, files });
  expect([...files]).toEqual(['pages/a.html']);
  expect(() => policy.claimSharePath({ path: 'pages/a.html/child', directory: false, aliases, files })).toThrow(expect.objectContaining({ code: 'UNSAFE_PATH', message: 'ZIP file/directory collision.' }));
  expect(() => policy.claimSharePath({ path: 'pages', directory: false, aliases, files })).toThrow(expect.objectContaining({ code: 'UNSAFE_PATH', message: 'Duplicate file or file/directory collision.' }));
});

it('masks credential names for structural checks without losing length or replacement-token spellings', () => {
  const seen: string[] = [];
  const guarded = createShareFilePolicy({ ...deps, checkTreePath: ({ relPath }) => { seen.push(relPath); return `blocked ${relPath}`; } });
  expect(() => guarded.validateSharePath({ path: 'vault/$&.txt' })).toThrow(expect.objectContaining({
    code: 'UNSAFE_PATH', message: "Share path 'vault/$&.txt' is unsafe: blocked vault/$&.txt",
  }));
  expect(seen).toEqual(['xxxxx/$&.txt']);
});

it('allows only the two projected database paths to bypass the host tree policy', () => {
  const checked: string[] = [];
  const guarded = createShareFilePolicy({ ...deps, checkTreePath: ({ relPath }) => {
    checked.push(relPath);
    return 'host refuses database files';
  } });
  guarded.validateSharePath({ path: 'database/content.db' });
  guarded.validateSharePath({ path: 'content.db' });
  expect(checked).toEqual([]);
  expect(() => guarded.validateSharePath({ path: 'other/content.db' })).toThrow(expect.objectContaining({
    code: 'UNSAFE_PATH', message: "Share path 'other/content.db' is unsafe: host refuses database files",
  }));
  expect(checked).toEqual(['other/content.db']);
});

it('still scans credential filenames when the caller omits the warning sink and shown path', () => {
  const scans: { text: string; options: unknown }[] = [];
  const guarded = createShareFilePolicy({ ...deps, redactSecretShapes: ({ text }, options) => {
    scans.push({ text, options });
    return { text, redactions: 0 };
  } });
  expect(guarded.requireShareSecretFree({ path: 'config/private.key', bytes: Buffer.from('public bytes') })).toBe(true);
  expect(scans).toEqual([
    { text: 'public bytes', options: { codeAware: false } },
    { text: 'config/private.key', options: { vendorOnly: true } },
    { text: 'config/private.key', options: undefined },
  ]);
});
