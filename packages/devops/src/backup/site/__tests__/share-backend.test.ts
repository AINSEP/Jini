import { describe, it, expect, vi } from "vitest";
import { createSiteShareBackend, type SiteShareHost, type SiteShareRecord, type SiteShareContent, type SiteShareBackendRequired } from "../share-backend.js";
import { SiteShareRefusal } from "../share-refusal.js";
import { SiteShareExportFailure } from "../share-export-failure.js";

const SEALED = { keyId: "k1", ciphertext: "c2VhbGVk", iv: "aXY=", alg: "aes-256-gcm" } as unknown as NonNullable<SiteShareRecord["sealedPassword"]>;
const row = (overrides: Partial<SiteShareRecord> = {}): SiteShareRecord => ({ shareId: "share-1", token: "TOKENTOKENTOKENA", site: "site-a", file: "site.zip", bytes: 3, sha256: "a".repeat(64), url: null,
  status: "active", createdAt: "2026-01-01T00:00:00Z", revokedAt: null, hasEncryptedKeys: true, sealedPassword: SEALED, ...overrides });
/** A neutral expiry policy: the host's day choices, wording and expired-link message. */
const EXPIRY = { choices: [7, 30, 90], copy: { choices: "7, 30 or 90 days, or never.", notHostedHere: "Only own-folder links can expire.", remote: ({ provider }: { provider: string }) => `${provider} links cannot expire.` },
  expiredMessage: ({ row }: { row: { expiresAt?: string | null | undefined } }) => `Expired ${row.expiresAt ?? "?"}.` } as const;
const unused = (): never => { throw new Error("unused host collaborator"); };

function host(overrides: Partial<SiteShareHost> = {}): SiteShareHost {
  return { redact: ({ text }) => ({ text: text.replaceAll("SECRET-VALUE", "[REDACTED]") }), isClosedFailure: () => false, noThemeId: "none",
    zipOnlyMessage: "ZIP only.", downloadUrl: ({ site, shareId }) => `/download/${site}/${shareId}`, appVersionOf: () => "1.2.3",
    checkShareLimits: () => undefined, newShareIdentity: () => ({ shareId: "share-new", token: "TOKENTOKENTOKENB" }), allocateStaticExportThemes: () => [],
    parseStaticExportInput: () => ({}), captureStaticSite: unused, buildShareZip: async () => Buffer.from("zip"), buildStaticSiteZip: unused,
    createSiteShare: async ({ site }) => { const { sealedPassword: _sealed, ...plain } = row({ shareId: "share-new", site, hasEncryptedKeys: false }); return plain; },
    acknowledgeSiteShare: unused, revokeSiteShare: unused, isOwnShareFolder: () => true, ownFolderProvider: "local-fs", expiry: EXPIRY, ...overrides };
}

function content(overrides: Partial<SiteShareContent> = {}): SiteShareContent {
  return { files: [], bufferedFiles: [{ path: "settings.json" }], scopeNotes: {}, totalBytes: 2, site: { folderName: "site-a" }, ...overrides };
}

function backend(options: { rows?: SiteShareRecord[]; reveal?: (input: { sealedPassword: unknown; shareId: string; workspaceId: string }) => Promise<{ password: string }>; host?: Partial<SiteShareHost>; prepare?: () => Promise<SiteShareContent>; staticSite?: SiteShareBackendRequired["staticSite"]; delivery?: SiteShareBackendRequired["delivery"] } = {}) {
  const rows = options.rows ?? [row()];
  const registry = { get: async ({ site, shareId }: { site: string; shareId: string }) => rows.find(r => r.site === site && r.shareId === shareId) ?? null, list: async () => rows };
  return createSiteShareBackend({ registry, site: "site-a", zip: {}, delivery: options.delivery ?? (async () => undefined), ownerPrincipalId: Promise.resolve("owner"),
    ...(options.staticSite ? { staticSite: options.staticSite } : {}), prepare: options.prepare ?? (async () => content()), host: host(options.host),
    ...(options.reveal ? { savedKeys: { reveal: options.reveal as never } } : {}) });
}
const code = (expected: string) => (error: unknown) => error instanceof SiteShareRefusal && error.code === expected;

describe("share backend password reveal", () => {
  it("opens the row's sealed password for the owner, bound to the share identity", async () => {
    const seen: unknown[] = [];
    const b = backend({ reveal: async input => { seen.push(input); return { password: "pw" }; } });
    await expect(b.revealPassword({ principalId: "owner", shareId: "share-1" })).resolves.toEqual({ password: "pw" });
    expect(seen).toEqual([{ sealedPassword: SEALED, shareId: "share-1", workspaceId: "site-a" }]);
  });
  it("refuses a non-owner FORBIDDEN without opening anything", async () => {
    let opened = 0;
    const b = backend({ reveal: async () => { opened++; return { password: "pw" }; } });
    await expect(b.revealPassword({ principalId: "someone-else", shareId: "share-1" })).rejects.toSatisfy(code("FORBIDDEN"));
    expect(opened).toBe(0);
  });
  it("treats revoked, keyless and unknown rows as NOT_FOUND", async () => {
    const b = backend({ rows: [row({ shareId: "revoked", status: "revoked" }), row({ shareId: "keyless", hasEncryptedKeys: false })], reveal: async () => ({ password: "pw" }) });
    for (const shareId of ["revoked", "keyless", "missing"]) await expect(b.revealPassword({ principalId: "owner", shareId })).rejects.toSatisfy(code("NOT_FOUND"));
  });
  it("refuses an ended share EXPIRED (tombstoned, or past its expiresAt before the sweep) without opening anything", async () => {
    let opened = 0;
    const b = backend({ rows: [row({ shareId: "tombstoned", status: "expired", expiresAt: "2999-01-01T00:00:00Z" }), row({ shareId: "lapsed", expiresAt: "2000-01-01T00:00:00Z" }), row({ shareId: "current", expiresAt: "2999-01-01T00:00:00Z" })],
      reveal: async () => { opened++; return { password: "pw" }; } });
    for (const shareId of ["tombstoned", "lapsed"]) await expect(b.revealPassword({ principalId: "owner", shareId })).rejects.toSatisfy(code("EXPIRED"));
    expect(opened).toBe(0);
    await expect(b.revealPassword({ principalId: "owner", shareId: "current" })).resolves.toEqual({ password: "pw" });
  });
  it("is UNAVAILABLE when no saved-keys port is wired", async () => {
    await expect(backend().revealPassword({ principalId: "owner", shareId: "share-1" })).rejects.toSatisfy(code("UNAVAILABLE"));
  });
});

describe("share backend host injection", () => {
  it("redacts scope notes through the injected redactor and returns them to the exporter", async () => {
    const b = backend({ prepare: async () => content({ scopeNotes: { extension: "left out: SECRET-VALUE" } }) });
    const result = await b.create({ principalId: "owner", signal: new AbortController().signal }, { waitMs: 5000 }) as { notes?: string[]; message?: string; downloadUrl: string };
    expect(result.notes).toEqual(["left out: [REDACTED]"]);
    expect(result.message).toBe("ZIP only.");
    expect(result.downloadUrl).toBe("/download/site-a/share-new");
  });
  it("lists views with the host download URL and never the token, storage or sealed password", async () => {
    const [listed] = await backend().list({});
    expect(listed).toMatchObject({ shareId: "share-1", downloadUrl: "/download/site-a/share-1", credentialWarnings: [], needsAcknowledgement: false });
    expect(Object.keys(listed!)).not.toEqual(expect.arrayContaining(["token"]));
    expect(JSON.stringify(listed)).not.toContain(SEALED.ciphertext);
  });
  it("passes a host closed failure through unwrapped and wraps any other failure with the injected app version", async () => {
    class ClosedFailure extends Error {}
    const closed = backend({ prepare: async () => { throw new ClosedFailure("disk full"); }, host: { isClosedFailure: ({ cause }) => cause instanceof ClosedFailure } });
    await expect(closed.create({ principalId: "owner", signal: new AbortController().signal }, { waitMs: 5000 })).rejects.toBeInstanceOf(ClosedFailure);
    const open = backend({ host: { buildShareZip: async () => { throw new Error("zip broke"); } } });
    await expect(open.create({ principalId: "owner", signal: new AbortController().signal }, { waitMs: 5000 })).rejects.toSatisfy((error: unknown) =>
      error instanceof SiteShareExportFailure && (error as SiteShareExportFailure & { step: string; appVersion?: string }).step === "archive" && (error as { appVersion?: string }).appVersion === "1.2.3");
  });
});

it("refuses public delivery of warned files before creating a share", async () => {
  const createSiteShare = vi.fn<SiteShareHost["createSiteShare"]>();
  const b = backend({
    prepare: async () => content({ credentialWarnings: [{ path: "settings.json", kind: "authorization header" }] }),
    delivery: async () => ({ provider: "remote", binding: "private" }),
    host: { createSiteShare },
  });
  await expect(b.create({ principalId: "owner", signal: new AbortController().signal }, { waitMs: 5000 })).rejects.toSatisfy(code("UNSAFE_FILE"));
  expect(createSiteShare).not.toHaveBeenCalled();
});

const fixedTime = new Date("2026-11-09T11:00:00Z");
const captureContext: NonNullable<SiteShareBackendRequired["staticSite"]> = {
  now: () => fixedTime,
  context: async () => ({ name: "Gallery", slug: "gallery", theme: "Gallery A", themeId: "a" }),
  themes: () => [{ themeId: "a", title: "Gallery A" }, { themeId: "b", title: "Gallery B" }],
};

it("captures selected themes in order, accounts for shared media once, and returns the static-download instructions", async () => {
  const capture = vi.fn<SiteShareHost["captureStaticSite"]>(async (ports, { themeId, publicUrl }) => {
    const snapshot = await ports.context();
    if (snapshot.themeId !== themeId || ports.now() !== fixedTime || publicUrl !== "https://gallery.example") throw new Error("Lost capture context");
    return { filename: `theme-${themeId}.zip`, themeId, files: [
      { path: "index.html", content: Buffer.from(snapshot.theme) },
      { path: "m/photo/cover.webp", content: Buffer.from(themeId === "b" ? "first bytes" : "other bytes") },
    ], metadata: { exportedAt: fixedTime.toISOString(), theme: snapshot.theme, routes: ["/"], failed: { routes: [], assets: [] }, skipped: { routes: [], assets: [], references: [] } } };
  });
  const allocate = vi.fn<SiteShareHost["allocateStaticExportThemes"]>(({ themeIds }) => themeIds.map(id => ({ themeId: id, name: `theme-${id}` })));
  const limits: Array<Array<{ path: string; bytes: number }>> = [];
  const build = vi.fn<SiteShareHost["buildStaticSiteZip"]>(async () => Buffer.from("zip"));
  const create = vi.fn<SiteShareHost["createSiteShare"]>(async ({ site, name }, options) => row({
    shareId: "static-share", site, file: name, ...(options.notices ? { notices: options.notices } : {}),
  }));
  const b = backend({ staticSite: captureContext, host: {
    allocateStaticExportThemes: allocate, buildStaticSiteZip: build, captureStaticSite: capture, createSiteShare: create,
    checkShareLimits: ({ files }) => { limits.push(files.map(file => ({ ...file }))); },
    parseStaticExportInput: () => ({ themeIds: ["b", "a"], publicUrl: "https://gallery.example" }),
  } });

  expect(await b.staticOptions({})).toEqual({ activeThemeId: "a", themes: [{ themeId: "a", name: "Gallery A" }, { themeId: "b", name: "Gallery B" }] });
  const result = await b.create({ principalId: "owner", format: "static", signal: new AbortController().signal }, { waitMs: 5000 });
  expect(capture.mock.calls.map(([, options]) => options)).toEqual([
    { themeId: "b", publicUrl: "https://gallery.example" }, { themeId: "a", publicUrl: "https://gallery.example" },
  ]);
  expect(allocate.mock.calls).toEqual(Array(2).fill([{ themeIds: ["a", "b"], siteSlug: "gallery" }]));
  expect(limits.at(-1)).toEqual([
    { path: "index.html", bytes: 9 }, { path: "m/photo/cover.webp", bytes: 11 }, { path: "index.html", bytes: 9 },
  ]);
  const packaged = build.mock.calls[0]![0];
  expect(packaged.copy.themeId).toBe("b");
  expect(packaged.activeThemeId).toBe("a");
  expect(packaged.copies.map(copy => [copy.themeId, copy.files.find(file => file.path === "m/photo/cover.webp")?.content.toString()])).toEqual([
    ["b", "first bytes"], ["a", "first bytes"],
  ]);
  expect(create.mock.calls.map(([args]) => [args.site, args.name, args.archive.toString()])).toEqual([["site-a", "theme-b.zip", "zip"]]);
  expect(result).toMatchObject({
    downloadUrl: "/download/site-a/static-share",
    message: "No domain was given, so sitemap.xml and feed.xml were left out. Extract the ZIP, then open index.html inside the extracted folder in your browser; it lists every exported theme and page. No local server is needed to view the exported pages. README.txt lists features that need a server.",
  });
  expect(b.hasWork?.({})).toBe(false);
});

it("refuses unavailable, unknown and failed static captures before packaging and releases the export lane", async () => {
  const signal = new AbortController().signal;
  const args = { principalId: "owner", format: "static" as const, signal };
  await expect(backend().staticOptions({})).rejects.toMatchObject({ code: "UNAVAILABLE", message: "Static exporter is unavailable in this context." });
  await expect(backend().create(args, { waitMs: 5000 })).rejects.toMatchObject({ code: "UNAVAILABLE", message: "Static exporter is unavailable in this context." });
  const capture = vi.fn<SiteShareHost["captureStaticSite"]>(async () => ({ reason: "render down" }));
  const zip = vi.fn<SiteShareHost["buildStaticSiteZip"]>();
  let selected = ["retired"];
  const b = backend({ staticSite: captureContext, host: {
    captureStaticSite: capture, buildStaticSiteZip: zip, parseStaticExportInput: () => ({ themeIds: selected }),
  } });
  await expect(b.create(args, { waitMs: 5000 })).rejects.toMatchObject({ code: "INVALID_INPUT", message: "Every selected theme must be installed and valid." });
  expect(capture).not.toHaveBeenCalled();
  selected = ["b"];
  await expect(b.create(args, { waitMs: 5000 })).rejects.toMatchObject({ code: "UNAVAILABLE", message: "b: render down" });
  expect(capture.mock.calls.map(([, options]) => options)).toEqual([{ themeId: "b", publicUrl: undefined }]);
  expect(zip).not.toHaveBeenCalled();
  expect(b.hasWork?.({})).toBe(false);
});

it("uses only the unstyled site when the theme is off and only offers expiry for local storage", async () => {
  const local = { provider: "local-fs", binding: "/catalog" };
  const resolve = vi.fn<SiteShareBackendRequired["delivery"]>()
    .mockResolvedValueOnce(local).mockRejectedValueOnce(new Error("storage discovery failed")).mockResolvedValueOnce({ provider: "remote" });
  const listThemes = vi.fn(captureContext.themes!);
  const b = backend({ staticSite: { ...captureContext, context: async () => ({ name: "Gallery", slug: "gallery", theme: "No theme", themeId: "none" }), themes: listThemes },
    delivery: resolve, host: { isOwnShareFolder: ({ storage }) => storage.provider === "local-fs" && storage.binding === "/catalog" },
  });
  expect(await b.staticOptions({})).toEqual({ activeThemeId: "none", themes: [{ themeId: "none", name: "Current site" }] });
  expect(listThemes).not.toHaveBeenCalled();
  expect(await b.expiryChoices({})).toEqual([7, 30, 90]);
  expect(await b.expiryChoices({})).toEqual([]);
  expect(await b.expiryChoices({})).toEqual([]);
  expect(resolve.mock.calls).toEqual([[{}], [{}], [{}]]);
});

it("acknowledges through the saved binding and still delegates revoke when remote storage resolution throws", async () => {
  const storage = { provider: "remote", binding: "previous-bucket", key: "key" };
  const rows = [row({ shareId: "retained", storage, needsAcknowledgement: true, credentialWarnings: [] })];
  const resolvedStore = { kind: "fixture" };
  const resolve = vi.fn<SiteShareBackendRequired["delivery"]>()
    .mockResolvedValueOnce(resolvedStore).mockRejectedValueOnce(new Error("provider offline"));
  const acknowledge = vi.fn<SiteShareHost["acknowledgeSiteShare"]>(async ({ site, shareId }) => {
    const existing = rows.find(item => item.site === site && item.shareId === shareId)!;
    const acknowledged = { ...existing, needsAcknowledgement: false };
    rows.splice(rows.indexOf(existing), 1, acknowledged);
    return acknowledged;
  });
  const revoke = vi.fn<SiteShareHost["revokeSiteShare"]>(async () => ({ ...rows[0]!, status: "revoked" }));
  const b = backend({ rows, delivery: resolve, host: { acknowledgeSiteShare: acknowledge, revokeSiteShare: revoke, isOwnShareFolder: () => false } });

  expect(await b.acknowledge({ shareId: "retained" })).toMatchObject({ needsAcknowledgement: false, downloadUrl: "/download/site-a/retained" });
  expect((await b.list({})).find(item => item.shareId === "retained")?.needsAcknowledgement).toBe(false);
  expect(await b.revoke({ shareId: "retained" })).toMatchObject({ status: "revoked", downloadUrl: "/download/site-a/retained" });
  expect(resolve.mock.calls).toEqual(Array(2).fill([{ provider: "remote", binding: "previous-bucket" }]));
  const request = { registry: b.registry, site: "site-a", shareId: "retained" };
  expect(acknowledge.mock.calls).toEqual([[request, { delivery: resolvedStore }]]);
  expect(revoke.mock.calls).toEqual([[request, { delivery: undefined }]]);
});

it("reports in-flight progress, blocks concurrent work and resumes only for the job owner", async () => {
  let release!: (value: SiteShareContent) => void;
  const held = new Promise<SiteShareContent>(resolve => { release = resolve; });
  const prepare = vi.fn(() => held);
  const b = backend({ prepare });
  const args = { principalId: "owner", signal: new AbortController().signal };
  const progress = await b.create(args, { waitMs: 0 }) as { jobId: string; phase: string; progress: unknown };
  const { jobId } = progress;
  expect(progress).toEqual({ jobId: expect.stringMatching(/^[a-f\d-]{36}$/), phase: "preparing", progress: {
    filesDone: 0, filesTotal: 0, bytesDone: 0, bytesTotal: 0,
  } });
  expect(b.hasWork?.({})).toBe(true);
  try {
    await expect(b.create({ ...args, jobId, principalId: "other" }, { waitMs: 0 })).rejects.toMatchObject({
      code: "JOB_NOT_FOUND", message: "Share job expired or belongs to another principal. Create a new export.",
    });
    await expect(b.create(args, { waitMs: 0 })).rejects.toMatchObject({
      code: "BUSY", message: "Another share export is running for this site. Wait for it to finish.",
    });
    expect(await b.create({ ...args, jobId }, { waitMs: 0 })).toEqual(progress);
  } finally { release(content()); }
  expect(await b.create({ ...args, jobId }, { waitMs: 5000 })).toMatchObject({
    downloadUrl: "/download/site-a/share-new", message: "ZIP only.",
  });
  expect(prepare).toHaveBeenCalledOnce();
  expect(b.hasWork?.({})).toBe(false);
});

it.each<{ label: string; changes: Partial<SiteShareRecord> }>([
  { label: 'already acknowledged', changes: { needsAcknowledgement: false } },
  { label: 'no remote locator', changes: { needsAcknowledgement: true } },
  { label: 'credential warning', changes: { needsAcknowledgement: true, credentialWarnings: [{ path: 'config', kind: 'credential filename' }] } },
])('acknowledges locally without resolving a delivery for $label', async ({ label, changes }) => {
  const original = row({ storage: { provider: 'remote', key: 'key' }, ...changes });
  const { storage: _omitted, ...withoutStorage } = original;
  const stored = label === 'no remote locator' ? withoutStorage : original;
  const delivery = vi.fn<SiteShareBackendRequired['delivery']>();
  const acknowledge = vi.fn<SiteShareHost['acknowledgeSiteShare']>(async () => ({ ...stored, needsAcknowledgement: false }));
  const b = backend({ rows: [stored], delivery, host: { acknowledgeSiteShare: acknowledge } });
  expect(await b.acknowledge({ shareId: stored.shareId })).toMatchObject({ shareId: stored.shareId, needsAcknowledgement: false });
  expect(delivery).not.toHaveBeenCalled();
  expect(acknowledge.mock.calls).toEqual([[{ registry: b.registry, site: 'site-a', shareId: stored.shareId }, { delivery: undefined }]]);
});

it.each([
  { status: 'revoked' as const, code: 'NOT_FOUND', message: 'This export is missing or was revoked.' },
  { status: 'expired' as const, code: 'EXPIRED', message: 'Expired 2026-01-08T00:00:00Z.' },
])('refuses acknowledgement of a $status share and releases the lane', async ({ status, code, message }) => {
  const acknowledge = vi.fn<SiteShareHost['acknowledgeSiteShare']>();
  const b = backend({ rows: [row({ status, expiresAt: '2026-01-08T00:00:00Z' })], host: { acknowledgeSiteShare: acknowledge } });
  await expect(b.acknowledge({ shareId: 'share-1' })).rejects.toMatchObject({ code, message });
  expect(acknowledge).not.toHaveBeenCalled();
  expect(b.hasWork?.({})).toBe(false);
});

it('uses the active theme title as identity when no theme id or roster is provided', async () => {
  const b = backend({ staticSite: { now: () => fixedTime, context: async () => ({ name: 'Site', slug: 'site', theme: 'Classic' }) } });
  expect(await b.staticOptions({})).toEqual({ activeThemeId: 'Classic', themes: [{ themeId: 'Classic', name: 'Classic' }] });
});

it('refuses an empty static selection before capture or delivery', async () => {
  const captureStaticSite = vi.fn<SiteShareHost['captureStaticSite']>();
  const b = backend({ staticSite: captureContext, host: { captureStaticSite, parseStaticExportInput: () => ({ themeIds: [] }) } });
  await expect(b.create({ principalId: 'owner', format: 'static', signal: new AbortController().signal }, { waitMs: 5000 })).rejects.toMatchObject({
    code: 'INVALID_INPUT', message: 'Select at least one theme to share.',
  });
  expect(captureStaticSite).not.toHaveBeenCalled();
  expect(b.hasWork?.({})).toBe(false);
});

it('returns verified public backup links without the ZIP-only message', async () => {
  const record = row({ shareId: 'share-new', url: 'https://download.example/site.zip' });
  const b = backend({ host: { createSiteShare: async () => record } });
  const result = await b.create({ principalId: 'owner', signal: new AbortController().signal }, { waitMs: 5000 });
  expect(result).toMatchObject({ shareId: 'share-new', url: 'https://download.example/site.zip' });
  expect(result).not.toHaveProperty('message');
});

it.each<Partial<SiteShareContent>>([
  { encryptedKeys: {} },
  { sealedPassword: {} },
  { bufferedFiles: [{ path: 'saved-keys.json' }] },
])('refuses a retired saved-key payload before archiving (%j)', async forbidden => {
  const { SAVED_KEYS_PATH } = await import('../saved-keys-port.js');
  const payload = 'bufferedFiles' in forbidden ? { bufferedFiles: [{ path: SAVED_KEYS_PATH }] } : forbidden;
  const zip = vi.fn<SiteShareHost['buildShareZip']>();
  const b = backend({ prepare: async () => content(payload), host: { buildShareZip: zip } });
  await expect(b.create({ principalId: 'owner', signal: new AbortController().signal }, { waitMs: 5000 })).rejects.toMatchObject({
    code: 'INVALID_INPUT', message: 'Exports no longer include saved keys. Update the export adapter and create this export again.',
  });
  expect(zip).not.toHaveBeenCalled();
  expect(b.hasWork?.({})).toBe(false);
});

it('shows archive progress while encoding and refuses another acknowledgement until that work completes', async () => {
  let reachedArchive!: () => void;
  const encoding = new Promise<void>(resolve => { reachedArchive = resolve; });
  let release!: (value: Buffer) => void;
  const held = new Promise<Buffer>(resolve => { release = resolve; });
  const b = backend({ host: { buildShareZip: async () => { reachedArchive(); return held; } } });
  const input = { principalId: 'owner', signal: new AbortController().signal };
  const running = await b.create(input, { waitMs: 0 }) as { jobId: string };
  await encoding;
  try {
    expect(await b.create({ ...input, jobId: running.jobId }, { waitMs: 0 })).toEqual({
      jobId: running.jobId, phase: 'archive-or-upload', progress: { filesDone: 0, filesTotal: 2, bytesDone: 0, bytesTotal: 2 },
    });
    await expect(b.acknowledge({ shareId: 'share-1' })).rejects.toMatchObject({ code: 'BUSY', message: 'Export acknowledgement is waiting for another export or delivery. Retry when it finishes.' });
  } finally {
    release(Buffer.from('zip'));
    await b.create({ ...input, jobId: running.jobId }, { waitMs: 5000 });
  }
  expect(b.hasWork?.({})).toBe(false);
});

it('returns the latest registry status when delivery finishes after a share was revoked', async () => {
  const revoked = row({ shareId: 'share-new', status: 'revoked', revokedAt: '2026-11-10T00:00:00Z' });
  const b = backend({ rows: [revoked], host: { createSiteShare: async () => row({ shareId: 'share-new' }) } });
  expect(await b.create({ principalId: 'owner', signal: new AbortController().signal }, { waitMs: 5000 })).toMatchObject({
    shareId: 'share-new', status: 'revoked', revokedAt: '2026-11-10T00:00:00Z',
  });
  expect((await b.list({})).map(item => ({ shareId: item.shareId, status: item.status }))).toEqual([{ shareId: 'share-new', status: 'revoked' }]);
});

it('omits domainless instructions when the static copy records a public origin', async () => {
  const b = backend({ staticSite: captureContext, host: {
    captureStaticSite: async () => ({ filename: 'gallery.zip', publicOrigin: 'https://gallery.example', files: [],
      metadata: { exportedAt: fixedTime.toISOString(), theme: 'Gallery A', routes: [], failed: { routes: [], assets: [] }, skipped: { routes: [], assets: [], references: [] } } }),
    buildStaticSiteZip: async () => Buffer.from('static zip'),
    createSiteShare: async (_, options) => row({ shareId: 'static', notices: options.notices ?? [] }),
  } });
  const result = await b.create({ principalId: 'owner', format: 'static', signal: new AbortController().signal }, { waitMs: 5000 });
  expect(result).toMatchObject({ shareId: 'static', notices: [], message: 'Extract the ZIP, then open index.html inside the extracted folder in your browser; it lists every exported theme and page. No local server is needed to view the exported pages. README.txt lists features that need a server.' });
});

it.each([undefined, { provider: 'local-fs', key: 'local-key' }])('delegates revocation without destination discovery for local or unbound storage (%j)', async storage => {
  const stored = storage === undefined ? row() : row({ storage });
  const delivery = vi.fn<SiteShareBackendRequired['delivery']>();
  const revoke = vi.fn<SiteShareHost['revokeSiteShare']>(async () => ({ ...stored, status: 'revoked' }));
  const b = backend({ rows: [stored], delivery, host: { revokeSiteShare: revoke } });
  expect(await b.revoke({ shareId: stored.shareId })).toMatchObject({ shareId: stored.shareId, status: 'revoked' });
  expect(delivery).not.toHaveBeenCalled();
  expect(revoke.mock.calls).toEqual([[{ registry: b.registry, site: 'site-a', shareId: stored.shareId }, { delivery: undefined }]]);
});

it('refuses a theme selection changed during capture before reading an uninstalled theme', async () => {
  const selected = ['a', 'b'];
  let reachedCapture!: () => void;
  const started = new Promise<void>(resolve => { reachedCapture = resolve; });
  let release!: (copy: Awaited<ReturnType<SiteShareHost['captureStaticSite']>>) => void;
  const held = new Promise<Awaited<ReturnType<SiteShareHost['captureStaticSite']>>>(resolve => { release = resolve; });
  const captureStaticSite = vi.fn<SiteShareHost['captureStaticSite']>(async () => { reachedCapture(); return held; });
  const buildStaticSiteZip = vi.fn<SiteShareHost['buildStaticSiteZip']>();
  const b = backend({ staticSite: captureContext, host: { captureStaticSite, buildStaticSiteZip, parseStaticExportInput: () => ({ themeIds: selected }) } });
  const result = b.create({ principalId: 'owner', format: 'static', signal: new AbortController().signal }, { waitMs: 5000 });
  const rejected = expect(result).rejects.toMatchObject({ code: 'INVALID_INPUT', message: "Selected theme 'removed' is not installed." });
  await started;
  selected[1] = 'removed';
  release({ filename: 'a.zip', files: [], metadata: { exportedAt: fixedTime.toISOString(), theme: 'A', routes: [], failed: { routes: [], assets: [] }, skipped: { routes: [], assets: [], references: [] } } });
  await rejected;
  expect(captureStaticSite.mock.calls.map(([, options]) => options.themeId)).toEqual(['a']);
  expect(buildStaticSiteZip).not.toHaveBeenCalled();
  expect(b.hasWork?.({})).toBe(false);
});

it.each([undefined, 'prepared-42'])('stamps archive failures with prepared app version %s and the injected engine version, then releases the lane', async appVersion => {
  const failure = new Error('encoder unavailable');
  const buildShareZip = vi.fn<SiteShareHost['buildShareZip']>()
    .mockRejectedValueOnce(failure).mockResolvedValue(Buffer.from('retry archive'));
  const b = createSiteShareBackend({
    registry: { get: async () => null, list: async () => [] }, site: 'site-a', zip: {},
    prepare: async () => content(), delivery: async () => undefined,
    host: host({ appVersionOf: () => appVersion, buildShareZip }),
  }, { now: () => Date.parse('2026-11-30T12:00:00Z'), appVersion: 'boundary-7', jiniVersion: 'engine-9' });
  const input = { principalId: 'owner', signal: new AbortController().signal };
  const attempt = b.create(input);
  await expect(attempt).rejects.toBeInstanceOf(SiteShareExportFailure);
  await expect(attempt).rejects.toMatchObject({
    message: 'Site export stopped during archive.', cause: failure, step: 'archive',
    appVersion, jiniVersion: 'engine-9', time: '2026-11-30T12:00:00.000Z',
  });
  expect(b.hasWork?.({})).toBe(false);
  expect(await b.create(input)).toMatchObject({ shareId: 'share-new', message: 'ZIP only.' });
  expect(buildShareZip).toHaveBeenCalledTimes(2);
});

it('cancels a waiting caller, aborts its export and releases the lane before a retry', async () => {
  const controller = new AbortController();
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const buildShareZip = vi.fn<SiteShareHost['buildShareZip']>()
    .mockImplementationOnce(async (_input, { signal }) => {
      entered();
      await new Promise<void>(resolve => { signal!.addEventListener('abort', () => resolve(), { once: true }); });
      signal!.throwIfAborted();
      return Buffer.from('must never be delivered');
    }).mockResolvedValue(Buffer.from('retry archive'));
  let failed!: () => void;
  const reported = new Promise<void>(resolve => { failed = resolve; });
  const createSiteShare = vi.fn(host().createSiteShare);
  const b = backend({ host: { buildShareZip, createSiteShare, isClosedFailure: () => { failed(); return false; } } });
  const result = b.create({ principalId: 'owner', signal: controller.signal }, { waitMs: 5000 });
  const cancelled = expect(result).rejects.toMatchObject({ code: 'CANCELLED', message: 'Share export was cancelled.' });
  await started;
  controller.abort();
  await cancelled;
  await reported;
  expect(createSiteShare.mock.calls).toEqual([]);
  expect(b.hasWork?.({})).toBe(false);
  expect(await b.create({ principalId: 'owner', signal: new AbortController().signal }, { waitMs: 5000 }))
    .toMatchObject({ shareId: 'share-new', message: 'ZIP only.' });
  expect(createSiteShare.mock.calls.map(([input]) => input.archive.toString())).toEqual(['retry archive']);
});

it('offers no expiry dates when delivery discovery has no destination', async () => {
  const delivery = vi.fn<SiteShareBackendRequired['delivery']>(async () => undefined);
  expect(await backend({ delivery }).expiryChoices({})).toEqual([]);
  expect(delivery.mock.calls).toEqual([[{}]]);
});

it('counts disk files and the manifest when preparation supplies no buffered files', async () => {
  const progress: unknown[] = [];
  const { bufferedFiles: _omitted, ...unbuffered } = content({ files: [{ path: 'media/photo.png' }], totalBytes: 73 });
  const b = backend({ prepare: async () => unbuffered,
    host: { buildShareZip: async (_input, options) => {
      progress.push({ ...options.progress });
      return Buffer.from('disk-only archive');
    } },
  });
  expect(await b.create({ principalId: 'owner', signal: new AbortController().signal }, { waitMs: 5000 }))
    .toMatchObject({ shareId: 'share-new', downloadUrl: '/download/site-a/share-new' });
  expect(progress).toEqual([{ filesDone: 0, filesTotal: 2, bytesDone: 0, bytesTotal: 73 }]);
  expect(b.hasWork?.({})).toBe(false);
});

it('refuses missing acknowledgement rows and key rows without a sealed password', async () => {
  const { sealedPassword: _omitted, ...unsealed } = row();
  const acknowledge = vi.fn<SiteShareHost['acknowledgeSiteShare']>();
  const reveal = vi.fn(async () => ({ password: 'must not open' }));
  const b = backend({ rows: [unsealed], reveal, host: { acknowledgeSiteShare: acknowledge } });
  await expect(b.acknowledge({ shareId: 'missing' })).rejects.toMatchObject({
    code: 'NOT_FOUND', message: 'This export is missing or was revoked.',
  });
  await expect(b.revealPassword({ principalId: 'owner', shareId: 'share-1' })).rejects.toMatchObject({
    code: 'NOT_FOUND', message: 'Export password not found for this site.',
  });
  expect(b.hasWork?.({})).toBe(false);
  expect(acknowledge.mock.calls).toEqual([]);
  expect(reveal.mock.calls).toEqual([]);
});
