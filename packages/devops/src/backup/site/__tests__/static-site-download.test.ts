import assert from "node:assert/strict";
import { access, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { escapeHtml } from "@jini-ai/core/text";
import { describe, it } from "vitest";
import { exportUrlLocations } from "../../../static-export/html-url-locations.js";
import { extractHtmlReferences, outputFileForUrl } from "../../../static-export/transforms.js";
import { SiteShareRefusal } from "../share-refusal.js";
import type { DownloadHtmlSourceEdits, Edit } from "../static-download-html.js";
import { captureStaticSite, prepareStaticReport, readmeText, type ExportReport, type StaticCopyHost } from "../static-copy.js";
import { landingPages } from "../static-download-landing.js";
import { staticDownloadLayout, type StaticDownloadCopy, type StaticDownloadHost } from "../static-download-layout.js";
import { createStaticSitePackager } from "../static-site-packager.js";

type ParsedElement = DefaultTreeAdapterMap["element"];

/** Counts calls so a test proves the injected seam, not a built-in copy, did the work. */
function countingEdits(): { edits: DownloadHtmlSourceEdits; calls: () => number } {
  let calls = 0;
  const edits: DownloadHtmlSourceEdits = {
    elements({ html }) {
      calls++;
      const pending: DefaultTreeAdapterMap["node"][] = [parse(html, { sourceCodeLocationInfo: true })];
      const found: ParsedElement[] = [];
      while (pending.length) {
        const node = pending.pop()!;
        if ("childNodes" in node) pending.push(...node.childNodes);
        if ("tagName" in node) found.push(node);
        if ("content" in node) pending.push(node.content);
      }
      return found;
    },
    attribute: ({ node, name }) => (node as ParsedElement).attrs.find(attr => attr.name === name)?.value,
    escapeHtml: ({ text }) => escapeHtml({ text }),
    editedHtml({ html, edits }) {
      const parts: string[] = [];
      let end = html.length;
      for (const edit of [...edits].sort((a: Edit, b: Edit) => b.startOffset - a.startOffset)) { parts.push(html.slice(edit.endOffset, end), edit.text); end = edit.startOffset; }
      parts.push(html.slice(0, end));
      return parts.reverse().join("");
    },
  };
  return { edits, calls: () => calls };
}

function report(files: { path: string; data: string }[] = [{ path: "index.html", data: "<html><head><title>Home | Demo</title></head><body>hi</body></html>" }]): ExportReport {
  return { outputDir: "/unused", routes: { succeeded: files.map(file => ({ path: "/", kind: "home", outputFile: file.path, data: file.data })), failed: [] },
    assets: { succeeded: [], failed: [] }, skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [] } as unknown as ExportReport;
}

function layoutHost(over: Partial<StaticDownloadHost> = {}): StaticDownloadHost {
  return { sourceEdits: countingEdits().edits, validateSharePath: () => undefined, sharePathAlias: ({ path }) => path.toLowerCase(),
    allocateThemes: ({ themeIds }) => themeIds.map(themeId => ({ themeId, name: `folder-${themeId}` })) as never,
    checkShareLimits: () => undefined, extractPlainText: ({ html }) => html,
    renderLanding: input => Buffer.from(JSON.stringify(input)),
    exportUrlLocations, extractHtmlReferences, outputFileForUrl, ...over };
}

const copy = (files: { path: string; content: Buffer }[]) => ({ files, siteSlug: "demo", themeId: "t1" });
const page = (path: string, title = "T") => ({ path, content: Buffer.from(`<html><head><title>${title}</title></head><body></body></html>`) });

describe("landingPages", () => {
  it("decodes titles through the injected extractor", () => {
    const pages = landingPages({ files: [page("sites/a/index.html", "Raw")], folder: "a", skip: new Set(), extractPlainText: ({ html }) => `decoded:${html}` });
    assert.equal(pages[0]!.title, "decoded:Raw");
  });
});

describe("prepareStaticReport", () => {
  it("rewrites HTML through the injected source edits", () => {
    const { edits, calls } = countingEdits();
    prepareStaticReport({ report: report(), sourceEdits: edits });
    assert.ok(calls() > 0);
  });

  it('names server dependencies by the delivered error page or an HTML asset fallback path', () => {
    const source = report([{ path: '/internal-not-found-probe', data: '<a href="/signin">Sign in</a>' }]);
    source.routes.succeeded[0] = { path: '/internal-not-found-probe', kind: 'not-found', outputFile: '404.html', data: '<a href="/signin">Sign in</a>' };
    source.assets.succeeded.push({ url: '/help/', outputFile: 'help/index.html', data: Buffer.from('<a href="/signin">Sign in</a>') });
    const prepared = prepareStaticReport({ report: source, sourceEdits: countingEdits().edits });
    assert.deepEqual(prepared.skipped.references, [
      { page: '/404.html', url: '/signin', attribute: 'href', reason: 'needs-server' },
      { page: '/help', url: '/signin', attribute: 'href', reason: 'needs-server' },
    ]);
    assert.deepEqual(prepared.files.map(file => [file.path, file.content.toString()]), [
      ['404.html', '<a href="/signin">Sign in</a>'], ['help/index.html', '<a href="/signin">Sign in</a>'],
    ]);
  });
});

it('the themed download README excludes redirect pages and explains sign-in and missing public-domain support', () => {
  const text = readmeText({ name: 'Museum', words: 'Friday morning', metadata: {
    exportedAt: '2026-01-02T03:04:05+00:00', theme: 'Gallery', routes: ['/', '/go/'], redirectFiles: ['go/index.html'],
    failed: { routes: [], assets: [] }, skipped: { routes: [], assets: [], references: [
      { page: '/', url: '/signin', attribute: 'href', reason: 'needs-server' },
      { page: '/', url: '/signin', attribute: 'href', reason: 'needs-server' },
    ] },
  }, rendered: { files: ['sites/gallery/index.html', 'sites/gallery/404.html', 'sites/gallery/go/index.html'].map(path => ({ path })) } }, { downloadTheme: 'gallery' }).toString();
  assert.equal(text, [
    'Museum — static copy', 'Exported: Friday morning (2026-01-02T03:04:05+00:00)', 'Theme: Gallery',
    'Contains: 1 pages and posts, 0 images, 0 videos.',
    'To look at it: extract the ZIP, then open index.html in your browser. It lists every exported theme and page.',
    'To publish it by hand: upload sites/gallery/ and media/ together, keeping them side by side.',
    'Page, asset, social images and llms.txt links are relative to their containing files; external links keep their URLs.',
    'Needs a server (does not work in this copy): Sign in on /.',
    'No public domain is set, so sitemap.xml was left out.',
    'The Sitemap line in robots.txt was removed and feed.xml was left out because both need absolute public URLs.',
    'Canonical and og:url metadata and JSON-LD url/@id values were removed.', '',
  ].join('\n'));
});

it('a plain static README counts delivered pages when no redirect inventory was supplied', () => {
  const text = readmeText({ name: 'Museum', metadata: {
    theme: 'Plain', routes: ['/', '/go/'], failed: { routes: [], assets: [] }, skipped: { routes: [], assets: [], references: [] },
  }, rendered: { publicOrigin: 'https://museum.example', files: [{ path: 'index.html' }, { path: 'go/index.html' }, { path: '404.html' }] } }).toString();
  assert.equal(text, [
    'Museum — static copy', 'Theme: Plain', 'Contains: 2 pages and posts, 0 images, 0 videos.',
    'Open with any static web host (links start at the site root).', '',
  ].join('\n'));
});

describe("captureStaticSite", () => {
  const ports = (seen: { dir?: string }) => ({ now: () => new Date("2026-01-02T03:04:05Z"), context: async () => ({ name: "My Site!", slug: "my", theme: "Th", timeZone: "UTC" }),
    render: async ({ outputDir }: { outputDir: string }) => { seen.dir = outputDir; return report(); } });
  const host = (over: Partial<StaticCopyHost> = {}): StaticCopyHost => ({ sourceEdits: countingEdits().edits, fileStem: () => "STEM", tempPrefix: "scratch-xyz-", ...over });

  it("names the file from the injected stem rule and the scratch folder from the injected prefix, then removes it", async () => {
    const seen: { dir?: string } = {};
    const result = await captureStaticSite({ ports: ports(seen), host: host() });
    assert.ok("filename" in result && result.filename === "STEM-static-2026-01-02-0304.zip");
    assert.ok(seen.dir && seen.dir.split("/").pop()!.startsWith("scratch-xyz-"));
    await assert.rejects(access(seen.dir!));
    assert.ok(!(await readdir(seen.dir!.slice(0, seen.dir!.lastIndexOf("/")))).some(name => name === seen.dir!.split("/").pop()));
  });

  it("renders into an injected host-owned temp root and finishes reading before the scope settles", async () => {
    const seen: { dir?: string } = {};
    const events: string[] = [];
    const owned = await mkdtemp(path.join(tmpdir(), "owned-root-"));
    const tempRoot = async <T>({ work }: { work: (o: { root: string }) => Promise<T> }): Promise<T> => {
      events.push("lock");
      try { return await work({ root: owned }); } finally { events.push("release"); await rm(owned, { recursive: true, force: true }); }
    };
    const result = await captureStaticSite({ ports: ports(seen), host: host() }, { tempRoot });
    assert.ok("filename" in result && result.filename === "STEM-static-2026-01-02-0304.zip");
    assert.equal(seen.dir, owned);
    assert.deepEqual(events, ["lock", "release"]);
  });

  it("refuses in plain words when the injected temp root cannot be prepared", async () => {
    const tempRoot = async (): Promise<never> => { throw new Error("lock busy"); };
    const result = await captureStaticSite({ ports: ports({}), host: host() }, { tempRoot });
    assert.deepEqual(result, { reason: "Static render folder could not be prepared: Error: lock busy" });
  });

  it("passes the selected theme and public URL to the renderer and dates the download in the site's zone", async () => {
    const seen: { outputDir: string; clean: boolean; themeId?: string; publicUrl?: string }[] = [];
    const result = await captureStaticSite({
      ports: {
        context: async () => ({ name: "Museum", slug: "museum", theme: "Gallery", themeId: "gallery", timeZone: "America/Los_Angeles" }),
        now: () => new Date("2026-01-02T03:04:05Z"),
        render: async ({ themeId, publicUrl, ...args }) => {
          seen.push({ ...args, ...(themeId === undefined ? {} : { themeId }), ...(publicUrl === undefined ? {} : { publicUrl }) });
          return { ...report(), publicOrigin: "https://museum.example", basePath: "/gallery" };
        },
      }, host: host(),
    }, { themeId: "gallery", publicUrl: "https://museum.example/gallery" });

    if ("reason" in result) throw new Error(result.reason);
    assert.deepEqual(seen.map(({ outputDir: _dir, ...call }) => call), [
      { clean: true, themeId: "gallery", publicUrl: "https://museum.example/gallery" },
    ]);
    assert.equal(result.filename, "STEM-static-2026-01-01-1904.zip");
    assert.equal(result.metadata.exportedAt, "2026-01-01T19:04:05-08:00");
    assert.equal(result.publicOrigin, "https://museum.example");
    assert.equal(result.basePath, "/gallery");
    assert.equal(result.files.find(file => file.path === "README.txt")?.content.toString().includes("No public domain is set"), false);
    await assert.rejects(access(seen[0]!.outputDir), { code: "ENOENT" });
  });

  it("does not present an error-document-only render as a downloadable site", async () => {
    const seen: { dir?: string } = {};
    const result = await captureStaticSite({
      ports: { ...ports(seen), render: async ({ outputDir }) => {
        seen.dir = outputDir;
        return report([{ path: "404.html", data: "<title>Not found</title>" }]);
      } }, host: host(),
    });
    assert.deepEqual(result, { reason: "The exporter produced no HTML pages." });
    if (seen.dir === undefined) throw new Error("Renderer never received a scratch directory");
    await assert.rejects(access(seen.dir), { code: "ENOENT" });
  });
});

describe("staticDownloadLayout", () => {
  it("allocates theme folders through the injected allocator", () => {
    const files = staticDownloadLayout({ copy: copy([page("index.html")]), host: layoutHost() });
    assert.ok(files.some(file => file.path === "sites/folder-t1/index.html"));
  });
  it("resolves content-route links through the injected URL parsers", () => {
    const home = { path: "index.html", content: Buffer.from('<html><head><title>T</title></head><body><a href="/about/">A</a></body></html>') };
    const files = staticDownloadLayout({ copy: copy([home, page("about/index.html")]), host: layoutHost() });
    assert.match(files.find(file => file.path === "sites/folder-t1/index.html")!.content.toString(), /href="about\/index\.html"/);
  });
  it("validates every source path through the injected policy", () => {
    const seen: string[] = [];
    staticDownloadLayout({ copy: copy([page("index.html"), page("about/index.html")]), host: layoutHost({ validateSharePath: ({ path }) => { seen.push(path); } }) });
    assert.deepEqual(seen, ["index.html", "about/index.html"]);
  });
  it("lets an injected policy refuse a path", () => {
    const refuse = () => { throw new SiteShareRefusal({ code: "UNSAFE", message: "no" }); };
    assert.throws(() => staticDownloadLayout({ copy: copy([page("index.html")]), host: layoutHost({ validateSharePath: refuse }) }), SiteShareRefusal);
  });
  it("de-duplicates destinations by the injected alias", () => {
    const files = staticDownloadLayout({ copy: copy([{ path: "a.css", content: Buffer.from("x") }, { path: "A.css", content: Buffer.from("y") }, page("index.html")]), host: layoutHost() });
    const names = files.map(file => file.path);
    assert.ok(names.includes("sites/folder-t1/a.css") && names.includes("sites/folder-t1/A-2.css"), names.join(","));
  });
  it("meters output through the injected limit check", () => {
    const sizes: number[] = [];
    staticDownloadLayout({ copy: copy([page("index.html")]), host: layoutHost({ checkShareLimits: ({ totalBytes }) => { sizes.push(totalBytes ?? 0); } }) });
    assert.ok(sizes.length >= 2 && sizes[sizes.length - 1]! > sizes[0]!);
  });
  it("lists landing titles through the injected extractor", () => {
    const files = staticDownloadLayout({ copy: copy([page("index.html", "Hello")]), host: layoutHost({ extractPlainText: () => "EXTRACTED" }) });
    assert.match(files.find(file => file.path === "index.html")!.content.toString(), /EXTRACTED/);
  });
  it("renders the root landing page only through the injected renderer", () => {
    const seen: unknown[] = [];
    const files = staticDownloadLayout({ copy: copy([page("index.html", "Hello")]),
      host: layoutHost({ renderLanding: input => { seen.push(input); return Buffer.from("HOST LANDING"); } }) });
    assert.equal(files.find(file => file.path === "index.html")!.content.toString(), "HOST LANDING");
    assert.deepEqual(seen, [{ siteName: "demo", exportedWords: undefined,
      themes: [{ title: "folder-t1", folder: "folder-t1", active: true, pages: [{ href: "sites/folder-t1/index.html", label: "/", title: "Hello" }] }] }]);
  });
});

describe("createStaticSitePackager", () => {
  const site = { name: "Demo", slug: "demo", theme: "Th", themeId: "t1" } as const;
  it("claims destinations through the injected claim, without a manifest", () => {
    const seen: unknown[] = [];
    const packager = createStaticSitePackager({ host: layoutHost(), claimArchivePaths: (_entries, options) => { seen.push(options); } });
    const result = packager.packageSite({ report: report(), site });
    assert.ok(result.ok);
    assert.deepEqual(seen, [{ manifest: false }]);
    assert.equal(packager.entryFile, "index.html");
  });
  it("turns a collision refusal into a result and rethrows anything else", () => {
    const fail = (error: Error) => createStaticSitePackager({ host: layoutHost(), claimArchivePaths: () => { throw error; } }).packageSite({ report: report(), site });
    const result = fail(new SiteShareRefusal({ code: "X", message: "path collision" }));
    assert.ok(!result.ok && result.kind === "destination-collision");
    assert.throws(() => fail(new SiteShareRefusal({ code: "X", message: "too big" })), SiteShareRefusal);
  });
});

it("keeps usable partial pages after rendering throws, skips symlinks, and removes its scratch folder", async () => {
  const outside = await mkdtemp(path.join(tmpdir(), "partial-asset-"));
  try {
    const file = path.join(outside, "not-for-export.html");
    await writeFile(file, "outside fixture bytes");
    let output: string | undefined;
    const result = await captureStaticSite({
      ports: { now: () => new Date("2026-01-02T03:04:05Z"), context: async () => ({ name: "Demo", slug: "demo", theme: "Gallery", timeZone: "UTC" }),
        render: async ({ outputDir }) => {
          output = outputDir;
          await writeFile(path.join(outputDir, "index.html"), "<title>Partial</title><a href='/signin'>Sign in</a>");
          await symlink(file, path.join(outputDir, "linked.html"));
          throw new Error("renderer disconnected");
        },
      },
      host: { sourceEdits: countingEdits().edits, tempPrefix: "partial-copy-", fileStem: () => "demo" },
    });
    if ("reason" in result) throw new Error(result.reason);
    assert.deepEqual(result.files.map(item => item.path).sort(), ["README.txt", "index.html"]);
    assert.equal(result.files.find(item => item.path === "index.html")!.content.toString(), "<title>Partial</title><a href='/signin'>Sign in</a>");
    assert.deepEqual(result.metadata.failed.routes, [{ path: "(export)", kind: "export", reason: "Error: renderer disconnected" }]);
    assert.deepEqual(result.metadata.skipped.references, [{ page: "/", url: "/signin", attribute: "href", reason: "needs-server" }]);
    assert.match(result.files.find(item => item.path === "README.txt")!.content.toString(), /Needs a server \(does not work in this copy\): Sign in on \//);
    if (!output) throw new Error("Renderer did not receive a scratch folder");
    await assert.rejects(access(output), { code: "ENOENT" });
  } finally { await rm(outside, { recursive: true, force: true }); }
});

it("describes missing pages and assets without disclosing a private media URL or counting redirects", () => {
  const data = report();
  const assetFailure = { reason: "access refused" };
  const readme = readmeText({
    name: "Museum", metadata: { theme: "Gallery", routes: ["/"], redirectFiles: ["redirect/index.html"],
      failed: { routes: [{ path: "/news", kind: "page", reason: "renderer failed" }],
        assets: [{ ...assetFailure, url: "/m/private-document-id" }, { ...assetFailure, url: "/assets/theme.css" }] },
      skipped: { routes: data.skippedManifestEntries, assets: [], references: [
        { page: "/", url: "/forms/contact/submit", attribute: "action", reason: "needs-server" },
        { page: "/", url: "/forms/survey/submit", attribute: "action", reason: "needs-server" },
      ] },
    }, rendered: { publicOrigin: "https://museum.example", files: ["index.html", "404.html", "redirect/index.html", "image.png", "video.webm"].map(path => ({ path })) },
  }).toString().split("\n");
  assert.ok(readme.includes("Contains: 1 pages and posts, 1 image, 1 video."));
  assert.ok(readme.includes("Not included: Page /news could not be rendered."));
  assert.ok(readme.includes("Not included: A media file could not be copied."));
  assert.ok(readme.includes("Not included: File /assets/theme.css could not be copied."));
  assert.ok(readme.includes("Needs a server (does not work in this copy): Contact form on /."));
  assert.ok(readme.includes("Needs a server (does not work in this copy): Form on /."));
  assert.equal(readme.some(line => line.includes("private-document-id") || line.includes("No public domain")), false);
});

it("rewrites CSS, srcset, manifest and discovery links against deduplicated media and portable theme paths", () => {
  const entry = (path: string, text: string) => ({ path, content: Buffer.from(text) });
  const first = copy([
    entry("index.html", '<link rel="stylesheet" href="/theme-assets/t1/styles/site.css"><link rel="manifest" href="/theme-assets/t1/app.webmanifest"><img srcset="/m/photo/public.webp 1x, https://cdn.example/photo.webp 2x">'),
    entry("theme-assets/t1/styles/site.css", 'body { background: url("/m/photo/public.webp"); }'),
    entry("theme-assets/t1/app.webmanifest", '{"start_url":"/","icons":[{"src":"/theme-assets/t1/favicon.ico"}]}'),
    entry("theme-assets/t1/favicon.ico", "icon"),
    entry("theme-assets/t1/fonts/logo.woff2", "font"),
    entry("theme-assets/t1/scripts/main.js", "script"),
    entry("theme-assets/t1/assets/hero.png", "theme image"),
    entry("llms.txt", "- [Home](/)\n"),
    entry("m/photo/public.webp", "first media"),
    entry("m/unreferenced/public.webp", "never reached"),
    entry("robots.txt", ""),
  ]);
  const second = { ...copy([entry("index.html", '<img src="/m/photo/public.webp">'), entry("m/photo/public.webp", "later media")]), themeId: "t2" };
  const files = new Map(staticDownloadLayout({ copy: first, copies: [first, second], host: layoutHost() }).map(file => [file.path, file.content.toString()]));

  assert.deepEqual([...files.keys()].filter(name => name.startsWith("media/")), ["media/photo.webp"]);
  assert.equal(files.get("media/photo.webp"), "first media");
  assert.match(files.get("sites/folder-t1/index.html")!, /srcset="\.\.\/\.\.\/media\/photo\.webp 1x, https:\/\/cdn\.example\/photo\.webp 2x"/);
  assert.equal(files.get("sites/folder-t2/index.html"), '<img src="../../media/photo.webp">');
  assert.equal(files.get("sites/folder-t1/css/site.css"), 'body { background: url("../../../media/photo.webp"); }');
  assert.deepEqual(JSON.parse(files.get("sites/folder-t1/app.webmanifest")!), { start_url: "index.html", icons: [{ src: "icons/favicon.ico" }] });
  assert.equal(files.get("sites/folder-t1/icons/favicon.ico"), "icon");
  assert.equal(files.get("sites/folder-t1/fonts/logo.woff2"), "font");
  assert.equal(files.get("sites/folder-t1/js/main.js"), "script");
  assert.equal(files.get("sites/folder-t1/images/hero.png"), "theme image");
  assert.equal(files.get("sites/folder-t1/llms.txt"), "- [Home](index.html)\n");
  assert.equal(files.get("sites/folder-t1/robots.txt"), "User-agent: *\nAllow: /\n");
  assert.equal(first.files.find(file => file.path === "m/photo/public.webp")?.content.toString(), "first media");
  assert.equal(second.files.find(file => file.path === "m/photo/public.webp")?.content.toString(), "later media");
});

it("removes the entire srcset candidate when its local media was not exported", () => {
  const files = staticDownloadLayout({
    copy: copy([
      { path: "index.html", content: Buffer.from('<img srcset="/m/photo/public.webp 1x, /m/unavailable/public.webp 2x">') },
      { path: "m/photo/public.webp", content: Buffer.from("public image") },
    ]),
    host: layoutHost(),
  });
  const html = files.find(file => file.path === "sites/folder-t1/index.html")!.content.toString();
  const { edits } = countingEdits();
  const image = edits.elements({ html }).find(node => node.tagName === "img");
  if (image === undefined) throw new Error("Packaged page lost its image");
  assert.equal(edits.attribute({ node: image, name: "srcset" }), "../../media/photo.webp 1x");
  assert.deepEqual([...extractHtmlReferences({ html })], [{ url: "../../media/photo.webp", attribute: "srcset" }]);
});

it('returns a safe omission reason when capture work fails inside the owned temp scope', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'copy-failed-work-'));
  try {
    const result = await captureStaticSite({
      ports: { now: () => new Date(0), context: async () => { throw new Error('context unavailable'); }, render: async () => report() },
      host: { sourceEdits: countingEdits().edits, fileStem: () => 'site', tempPrefix: 'unused-' },
    }, { tempRoot: async ({ work }) => work({ root }) });
    assert.deepEqual(result, { reason: 'Error: context unavailable' });
    assert.deepEqual(await readdir(root), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('rewrites refresh targets, ignores base tags and keeps foreign, fragment and malformed URLs', () => {
  const html = '<head><base href="/prefix/"><meta http-equiv="refresh" content="0; url=/prefix/about/"></head>'
    + '<body><a href="#part">Part</a><a href="//cdn.example/a">CDN</a><a href="http://[">Broken</a>'
    + '<a href="https://foreign.example/page">Foreign</a></body>';
  const files = staticDownloadLayout({ copy: { ...copy([{ path: 'index.html', content: Buffer.from(html) }, page('about/index.html')]), basePath: '/prefix/' }, host: layoutHost() });
  const rendered = files.find(file => file.path === 'sites/folder-t1/index.html')!.content.toString();
  assert.equal(rendered, '<head><meta http-equiv="refresh" content="0; url=about/index.html"></head>'
    + '<body><a href="#part">Part</a><a href="//cdn.example/a">CDN</a><a href="http://[">Broken</a>'
    + '<a href="https://foreign.example/page">Foreign</a></body>');
});

it('preserves malformed manifests and binary files while relocating nonstandard theme assets', () => {
  const files = staticDownloadLayout({ copy: copy([
    page('index.html'), { path: 'theme-assets/t1/icons/app.ico', content: Buffer.from([0, 255]) },
    { path: 'theme-assets/t1/font/display.woff2', content: Buffer.from([4, 5]) },
    { path: 'theme-assets/t1/raw/custom.bin', content: Buffer.from([9, 0]) },
    { path: 'theme-assets/t1/app.webmanifest', content: Buffer.from('{broken') },
  ]), host: layoutHost() });
  assert.deepEqual(files.filter(file => file.path !== 'index.html').map(file => [file.path, file.content]), [
    ['sites/folder-t1/index.html', page('index.html').content],
    ['sites/folder-t1/icons/app.ico', Buffer.from([0, 255])],
    ['sites/folder-t1/fonts/display.woff2', Buffer.from([4, 5])],
    ['sites/folder-t1/raw/custom.bin', Buffer.from([9, 0])],
    ['sites/folder-t1/app.webmanifest', Buffer.from('{broken')],
  ]);
});

it('allocates fallback theme identity and landing names for a minimal capture', () => {
  const files = staticDownloadLayout({ copy: { files: [page('index.html')] }, host: layoutHost() });
  assert.deepEqual(files.map(file => file.path), ['sites/folder-site/index.html', 'index.html']);
  assert.deepEqual(JSON.parse(files.find(file => file.path === 'index.html')!.content.toString()), {
    siteName: 'Website', themes: [{ title: 'folder-site', folder: 'folder-site', active: false,
      pages: [{ href: 'sites/folder-site/index.html', label: '/', title: 'T' }] }],
  });
});

it('strips only the complete export prefix and retains query and fragment on unresolved page links', () => {
  const html = '<a href="/prefix?lang=fr#home">Home</a><a href="/prefix/missing/?q=1#part">Missing</a>'
    + '<a href="/prefix-other?x=2#outside">Outside</a>';
  const files = staticDownloadLayout({ copy: { ...copy([{ path: 'index.html', content: Buffer.from(html) }]),
    basePath: '/prefix', publicOrigin: 'https://museum.example' }, host: layoutHost() });
  assert.equal(files.find(file => file.path === 'sites/folder-t1/index.html')!.content.toString(),
    '<a href="index.html?lang=fr#home">Home</a><a href="missing?q=1#part">Missing</a>'
    + '<a href="prefix-other?x=2#outside">Outside</a>');
});

it('rewrites quoted and unquoted inline CSS but preserves backend actions and identity links', () => {
  const html = '<link rel="canonical" href="https://museum.example/prefix/">'
    + '<link rel="alternate" type="application/rss+xml" href="https://museum.example/feed.xml">'
    + '<form action="/prefix/send"></form><style>.a{background:url(/prefix/m/photo/public.png)}</style>'
    + '<div style="background:url(\'/prefix/m/photo/public.png\')"></div>';
  const files = staticDownloadLayout({ copy: { ...copy([
    { path: 'index.html', content: Buffer.from(html) }, { path: 'm/photo/public.png', content: Buffer.from('picture') },
  ]), basePath: '/prefix', publicOrigin: 'https://museum.example' }, host: layoutHost() });
  assert.equal(files.find(file => file.path === 'sites/folder-t1/index.html')!.content.toString(),
    '<link rel="canonical" href="https://museum.example/prefix/">'
    + '<link rel="alternate" type="application/rss+xml" href="https://museum.example/feed.xml">'
    + '<form action="/prefix/send"></form><style>.a{background:url(../../media/photo.png)}</style>'
    + '<div style="background:url(\'../../media/photo.png\')"></div>');
  assert.equal(files.find(file => file.path === 'media/photo.png')!.content.toString(), 'picture');
});

it('preserves a foreign srcset candidate whose quotes were escaped for the discovery parser', () => {
  const html = '<img srcset=\'https://cdn.example/a"b.png 1x\'>';
  const files = staticDownloadLayout({ copy: copy([{ path: 'index.html', content: Buffer.from(html) }]), host: layoutHost() });
  assert.equal(files.find(file => file.path === 'sites/folder-t1/index.html')!.content.toString(), html);
});

it('allocates collision-safe names for extensionless assets without changing either file', () => {
  const files = staticDownloadLayout({ copy: copy([
    { path: 'index.html', content: Buffer.from('<a href="/theme-assets/t1/raw/LICENSE">A</a><a href="/theme-assets/t1/raw/license">B</a>') },
    { path: 'theme-assets/t1/raw/LICENSE', content: Buffer.from('upper') },
    { path: 'theme-assets/t1/raw/license', content: Buffer.from('lower') },
  ]), host: layoutHost() });
  const byPath = new Map(files.map(file => [file.path, file.content.toString()]));
  assert.equal(byPath.get('sites/folder-t1/raw/LICENSE'), 'upper');
  assert.equal(byPath.get('sites/folder-t1/raw/license-2'), 'lower');
  assert.equal(byPath.get('sites/folder-t1/index.html'), '<a href="raw/LICENSE">A</a><a href="raw/license-2">B</a>');
});

it.each([false, true])('combines generated theme readmes and counts shared media only for multiple copies (%s)', multiple => {
  const metadata = { theme: 'Gallery', routes: ['/'], redirectFiles: ['redirect/index.html', 'missing/index.html'],
    failed: { routes: [], assets: [] }, skipped: { routes: [], assets: [], references: [] } };
  const first: StaticDownloadCopy = { files: [page('index.html', 'Home'), page('redirect/index.html', 'Redirect'),
    { path: 'README.txt', content: Buffer.from('captured readme must be replaced') }],
    readme: { name: 'Museum', words: 'Exported today' }, metadata };
  const second: StaticDownloadCopy = { ...first, metadata: { ...metadata, theme: 'Night' } };
  const files = staticDownloadLayout({ copy: first, copies: multiple ? [first, second] : [first],
    themes: multiple ? [{ themeId: 'Gallery', name: 'gallery' }, { themeId: 'Night', name: 'night' }] : undefined,
    host: layoutHost({ allocateThemes: ({ themeIds }) => themeIds.map(themeId => ({ themeId, name: themeId.toLowerCase() })) }) });
  const generated = files.filter(file => file.path === 'README.txt');
  assert.equal(generated.length, 1);
  const text = generated[0]!.content.toString();
  assert.equal(text.includes('captured readme must be replaced'), false);
  assert.equal(text.includes('Shared media: 0 files in media/.'), multiple);
  assert.deepEqual(text.split('\n').filter(line => line.startsWith('Theme: ')), multiple ? ['Theme: Gallery', 'Theme: Night'] : ['Theme: Gallery']);
  assert.deepEqual(text.split('\n').filter(line => line.endsWith(' — static copy')), multiple ? ['Museum — static copy', 'Museum — static copy'] : ['Museum — static copy']);
  const landing = JSON.parse(files.find(file => file.path === 'index.html')!.content.toString());
  assert.equal(landing.siteName, 'Museum');
  assert.equal(landing.exportedWords, 'Exported today');
  assert.deepEqual(landing.themes, (multiple ? ['gallery', 'night'] : ['gallery']).map(folder => ({
    title: folder === 'gallery' ? 'Gallery' : 'Night', folder, active: false,
    pages: [{ href: `sites/${folder}/index.html`, label: '/', title: 'Home' }],
  })));
});

it('refuses a supplied theme allocation that does not contain the captured theme', () => {
  assert.throws(() => staticDownloadLayout({ copy: copy([page('index.html')]), themes: [], host: layoutHost() }), {
    name: 'Error', message: 'Static download has no allocated theme folder',
  });
});
