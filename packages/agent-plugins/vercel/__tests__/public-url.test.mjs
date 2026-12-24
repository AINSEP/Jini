import assert from "node:assert/strict";
import test from "node:test";
import { bindVercel } from "../targets/vercel.mjs";
import { createFakeDeployHostKit } from "../../__tests__/fake-deploy-host-kit.mjs";

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

function targetWith(fetch) {
  const kit = { ...createFakeDeployHostKit(), fetch };
  const { VercelDeployTarget } = bindVercel(kit);
  return new VercelDeployTarget({ token: "synthetic-token", teamId: "team_1" });
}

test("Vercel resolves the API-reported production domain before rendering, including a renamed alias", async () => {
  const calls = [];
  const target = targetWith(async (url, init, options) => {
    calls.push({ url, init, options });
    return json({ domains: [{ name: "renamed.vercel.app", verified: true }], pagination: { next: null } });
  });
  assert.equal(await target.resolvePublicUrl({ projectName: "Zoran" }), "https://renamed.vercel.app");
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.pathname, "/v9/projects/zoran/domains");
  for (const [key, value] of Object.entries({ teamId: "team_1", production: "true", redirects: "false", verified: "true", limit: "100" })) assert.equal(url.searchParams.get(key), value);
  assert.equal(calls[0].init.headers.Authorization, "Bearer synthetic-token");
  assert.ok(calls[0].options.timeoutMs > 0);
});

test("a first publish creates the missing project, then reads its assigned domain instead of guessing", async () => {
  const calls = [];
  const responses = [json({ error: { code: "not_found" } }, 404), json({ id: "prj_1" }), json({ domains: [{ name: "zoran-unique.vercel.app", verified: true }], pagination: { next: null } })];
  const target = targetWith(async (url, init) => { calls.push({ url, init }); return responses.shift(); });
  assert.equal(await target.resolvePublicUrl({ projectName: "Zoran" }), "https://zoran-unique.vercel.app");
  assert.equal(calls.length, 3);
  assert.equal(new URL(calls[1].url).pathname, "/v11/projects");
  assert.equal(calls[1].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[1].init.body), { name: "zoran", framework: null });
});

test("a denied domain lookup never provisions a project or guesses its URL", async () => {
  let calls = 0;
  const target = targetWith(async () => { calls++; return json({ error: { message: "denied" } }, 403); });
  await assert.rejects(target.resolvePublicUrl({ projectName: "Zoran" }), /denied/);
  assert.equal(calls, 1);
});

test("missing or oversized domain inventories fail before upload", async () => {
  for (const body of [{ domains: [] }, { domains: [{ name: "zoran.vercel.app", verified: true }], pagination: { next: 1 } }, { domains: Array.from({ length: 101 }, () => ({ name: "zoran.vercel.app", verified: true })) }]) {
    const target = targetWith(async () => json(body));
    await assert.rejects(target.resolvePublicUrl({ projectName: "Zoran" }), /public domain|100/);
  }
});

// A custom domain beats `<project>.vercel.app` once Vercel says its DNS points at Vercel. Names are
// example.* throughout; the project "Zoran" is the fixture's `zoran`.

const domain = (name, extra = {}) => ({ name, verified: true, ...extra });

/**
 * A fake Vercel: the project's domain inventory, plus `GET /v6/domains/<host>/config` answered from
 * `config[host]`: a boolean is that host's `misconfigured`, a function builds (or throws) the response.
 * A host missing from `config` is unknown to Vercel (404).
 */
function vercelWith({ domains, config = {}, calls = [] }) {
  return targetWith(async (url, init) => {
    const { pathname } = new URL(url);
    calls.push({ url, init, pathname });
    if (pathname === "/v9/projects/zoran/domains") return json({ domains, pagination: { next: null } });
    const answer = config[decodeURIComponent(pathname.split("/")[3])];
    if (typeof answer === "function") return answer();
    return answer === undefined ? json({ error: { code: "not_found" } }, 404) : json({ configuredBy: answer ? null : "CNAME", misconfigured: answer });
  });
}

/** The hosts whose DNS was looked up, in order. */
const lookedUp = calls => calls.filter(call => call.pathname.endsWith("/config")).map(call => decodeURIComponent(call.pathname.split("/")[3]));

const publicUrlOf = target => target.resolvePublicUrl({ projectName: "Zoran" });

test("a custom domain whose DNS points at Vercel is the public address, not <project>.vercel.app", async () => {
  for (const domains of [[domain("zoran.vercel.app"), domain("example.com")], [domain("example.com"), domain("zoran.vercel.app")]]) {
    const calls = [];
    assert.equal(await publicUrlOf(vercelWith({ domains, config: { "example.com": false }, calls })), "https://example.com");
    const check = calls.find(call => call.pathname === "/v6/domains/example.com/config");
    assert.equal(new URL(check.url).searchParams.get("teamId"), "team_1");
    assert.equal(check.init.headers.Authorization, "Bearer synthetic-token");
  }
});

test("without a custom domain the project's own vercel.app name is used, with no DNS check", async () => {
  const calls = [];
  const domains = [domain("other.vercel.app"), domain("zoran.vercel.app")];
  assert.equal(await publicUrlOf(vercelWith({ domains, calls })), "https://zoran.vercel.app");
  assert.deepEqual(lookedUp(calls), []);
});

test("several custom domains: shortest name first, then alphabetical, whatever order the API lists them in", async () => {
  const names = ["www.example.com", "shop.example.com", "example.com", "zoran.vercel.app"];
  const config = { "www.example.com": false, "shop.example.com": false, "example.com": false };
  for (const order of [names, [...names].reverse()]) {
    assert.equal(await publicUrlOf(vercelWith({ domains: order.map(name => domain(name)), config })), "https://example.com");
  }
});

test("two custom domains of equal length: the alphabetical one wins in either API order", async () => {
  const config = { "a.example.org": false, "b.example.org": false };
  for (const names of [["a.example.org", "b.example.org"], ["b.example.org", "a.example.org"]]) {
    assert.equal(await publicUrlOf(vercelWith({ domains: names.map(name => domain(name)), config })), "https://a.example.org");
  }
});

test("two custom domains where only the later-sorted one is live: it wins in either API order", async () => {
  const config = { "example.com": true, "www.example.com": false };
  for (const names of [["example.com", "www.example.com"], ["www.example.com", "example.com"]]) {
    assert.equal(await publicUrlOf(vercelWith({ domains: names.map(name => domain(name)), config })), "https://www.example.com");
  }
});

test("a custom domain whose DNS is not set up is skipped for the next one, and the first confirmed one ends the checks", async () => {
  const calls = [];
  const domains = [domain("www.example.com"), domain("example.com"), domain("shop.example.com"), domain("zoran.vercel.app")];
  const config = { "example.com": true, "www.example.com": false, "shop.example.com": false };
  assert.equal(await publicUrlOf(vercelWith({ domains, config, calls })), "https://www.example.com");
  assert.deepEqual(lookedUp(calls), ["example.com", "www.example.com"]);
});

test("a custom domain whose DNS is not set up leaves the vercel.app name as the public address", async () => {
  const domains = [domain("example.com"), domain("zoran.vercel.app")];
  assert.equal(await publicUrlOf(vercelWith({ domains, config: { "example.com": true } })), "https://zoran.vercel.app");
});

test("a failed DNS lookup never fails the publish: the vercel.app name is used", async () => {
  const failures = {
    denied: () => json({ error: { code: "forbidden" } }, 403),
    "server error": () => json({ error: { message: "boom" } }, 500),
    "not JSON": () => new Response("<html>", { status: 200 }),
    "no verdict": () => json({}),
    "network error": () => { throw new Error("fetch failed"); },
    redirected: () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } }),
  };
  for (const [label, answer] of Object.entries(failures)) {
    const domains = [domain("example.com"), domain("zoran.vercel.app")];
    assert.equal(await publicUrlOf(vercelWith({ domains, config: { "example.com": answer } })), "https://zoran.vercel.app", label);
  }
});

test("with no vercel.app name and no DNS answer, the custom domain is used rather than a new refusal", async () => {
  const domains = [domain("www.example.com"), domain("example.com")];
  const config = { "example.com": () => json({}, 500), "www.example.com": true };
  assert.equal(await publicUrlOf(vercelWith({ domains, config })), "https://example.com");
});

test("a project with many custom domains costs at most five DNS lookups", async () => {
  const calls = [];
  const hosts = Array.from({ length: 7 }, (_, index) => `d${index}.example.com`);
  const config = Object.fromEntries(hosts.map(host => [host, true]));
  assert.equal(await publicUrlOf(vercelWith({ domains: [domain("zoran.vercel.app"), ...hosts.map(host => domain(host))], config, calls })), "https://zoran.vercel.app");
  assert.deepEqual(lookedUp(calls), hosts.slice(0, 5));
});

test("a redirecting custom domain is never the address; its target is", async () => {
  const calls = [];
  const domains = [domain("example.com", { redirect: "www.example.com" }), domain("www.example.com"), domain("zoran.vercel.app")];
  assert.equal(await publicUrlOf(vercelWith({ domains, config: { "example.com": false, "www.example.com": false }, calls })), "https://www.example.com");
  assert.deepEqual(lookedUp(calls), ["www.example.com"]);
});

test("branch, unverified and wildcard domains are never looked up or chosen", async () => {
  const calls = [];
  const domains = [domain("zoran.vercel.app"), domain("preview.example.com", { gitBranch: "dev" }), domain("pending.example.com", { verified: false }), domain("*.example.com")];
  assert.equal(await publicUrlOf(vercelWith({ domains, calls })), "https://zoran.vercel.app");
  assert.deepEqual(lookedUp(calls), []);
});

test("a wildcard alone is not a public domain", async () => {
  await assert.rejects(publicUrlOf(vercelWith({ domains: [domain("*.example.com")] })), /public domain/);
});
