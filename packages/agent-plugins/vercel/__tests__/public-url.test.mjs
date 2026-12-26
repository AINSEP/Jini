import assert from "node:assert/strict";
import test from "node:test";
import { bindVercel } from "../targets/vercel.mjs";
import { createFakeDeployHostKit } from "../../__tests__/fake-deploy-host-kit.mjs";

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

/** `overrides` replace parts of the fake host kit; `sleep` never really waits unless a test asks it to. */
function targetWith(fetch, overrides = {}) {
  const kit = { ...createFakeDeployHostKit(), fetch, sleep: async () => {}, ...overrides };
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
function vercelFetch({ domains, config = {}, calls = [] }) {
  return async (url, init) => {
    const { pathname } = new URL(url);
    calls.push({ url, init, pathname });
    if (pathname === "/v9/projects/zoran/domains") return json({ domains, pagination: { next: null } });
    const answer = config[decodeURIComponent(pathname.split("/")[3])];
    if (typeof answer === "function") return answer();
    return answer === undefined ? json({ error: { code: "not_found" } }, 404) : json({ configuredBy: answer ? null : "CNAME", misconfigured: answer });
  };
}

/** The fake Vercel as a target. `sleeps` collects the waits the target asked for (none really happen). */
function vercelWith({ domains, config = {}, calls = [], sleeps = [] }) {
  return targetWith(vercelFetch({ domains, config, calls }), { sleep: async ms => { sleeps.push(ms); } });
}

/** A config answer that gives each of `steps` in turn, then repeats the last: a hiccup, then a verdict. */
const inTurn = (...steps) => {
  let at = 0;
  return () => steps[Math.min(at++, steps.length - 1)]();
};
const rateLimited = () => json({ error: { code: "rate_limited" } }, 429);
const verdict = misconfigured => () => json({ misconfigured });

/** One publish of a one-file site through the fake Vercel: the DNS fake plus just enough of the deployment API. */
async function publishWith({ domains, config, poll = () => json({ readyState: "READY", url: "zoran-1.vercel.app" }) }) {
  const inner = vercelFetch({ domains, config });
  const stored = new Set();
  const fetch = async (url, init) => {
    if (url.includes("/v2/files")) { stored.add(new Headers(init.headers).get("x-vercel-digest")); return json({}); }
    if (init.method === "POST" && url.includes("/v13/deployments")) {
      const missing = JSON.parse(init.body).files.map(file => file.sha).filter(sha => !stored.has(sha));
      return missing.length ? json({ error: { code: "missing_files", missing } }, 400) : json({ id: "dpl_1", readyState: "QUEUED", url: "zoran-1.vercel.app" });
    }
    if (url.includes("/v13/deployments/dpl_1")) return poll();
    return inner(url, init);
  };
  const waitForReachableDeploymentUrl = async () => ({ status: "ready", url: "https://zoran.vercel.app", statusMessage: "Reachable." });
  const target = targetWith(fetch, { waitForReachableDeploymentUrl });
  await target.resolvePublicUrl({ projectName: "Zoran" });
  return target.publish({ files: [{ file: "index.html", data: "page" }], projectName: "Zoran" });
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

// A lookup Vercel could not answer ("unknown": rate limit, 5xx, timeout, network error, no verdict) is
// asked once more after a wait; a refusal or a redirect would say the same again, so it is not.

const unknownAnswers = {
  "rate limited": rateLimited,
  "server error": () => json({ error: { message: "boom" } }, 500),
  "request timeout": () => json({}, 408),
  "not JSON": () => new Response("<html>", { status: 200 }),
  "no verdict": () => json({}),
  "network error": () => { throw new Error("fetch failed"); },
  "timed out": () => { throw new Error("fetch timed out after 15000ms: https://api.vercel.com/v6/domains/example.com/config"); },
};

const finalAnswers = {
  denied: () => json({ error: { code: "forbidden" } }, 403),
  "not found": () => json({ error: { code: "not_found" } }, 404),
  "bad request": () => json({ error: { code: "bad_request" } }, 400),
  redirected: () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } }),
};

test("a lookup Vercel cannot answer is asked once more after a wait, then the vercel.app name is used", async () => {
  for (const [label, answer] of Object.entries(unknownAnswers)) {
    const calls = [];
    const sleeps = [];
    const domains = [domain("example.com"), domain("zoran.vercel.app")];
    assert.equal(await publicUrlOf(vercelWith({ domains, config: { "example.com": answer }, calls, sleeps })), "https://zoran.vercel.app", label);
    assert.deepEqual(lookedUp(calls), ["example.com", "example.com"], label);
    assert.deepEqual(sleeps, [1000], label);
  }
});

test("one failed lookup followed by a verdict keeps the answer: the custom domain stays when it is live", async () => {
  for (const [label, answer] of Object.entries(unknownAnswers)) {
    const calls = [];
    const sleeps = [];
    const domains = [domain("example.com"), domain("zoran.vercel.app")];
    const config = { "example.com": inTurn(answer, verdict(false)) };
    assert.equal(await publicUrlOf(vercelWith({ domains, config, calls, sleeps })), "https://example.com", label);
    assert.deepEqual(lookedUp(calls), ["example.com", "example.com"], label);
    assert.deepEqual(sleeps, [1000], label);
  }
});

test("one failed lookup followed by 'not live' counts as not live: the walk goes on to the next domain", async () => {
  const calls = [];
  const domains = [domain("example.com"), domain("www.example.com"), domain("zoran.vercel.app")];
  const config = { "example.com": inTurn(rateLimited, verdict(true)), "www.example.com": false };
  assert.equal(await publicUrlOf(vercelWith({ domains, config, calls })), "https://www.example.com");
  assert.deepEqual(lookedUp(calls), ["example.com", "example.com", "www.example.com"]);
});

test("two failed lookups end the checks: no further domain is asked, and the vercel.app name is used", async () => {
  const calls = [];
  const sleeps = [];
  const domains = [domain("example.com"), domain("www.example.com"), domain("zoran.vercel.app")];
  const config = { "example.com": rateLimited, "www.example.com": false };
  assert.equal(await publicUrlOf(vercelWith({ domains, config, calls, sleeps })), "https://zoran.vercel.app");
  assert.deepEqual(lookedUp(calls), ["example.com", "example.com"]);
  assert.deepEqual(sleeps, [1000]);
});

test("a refusal, a missing domain or a redirect is not asked again: the domain is not confirmed, and the next is tried", async () => {
  for (const [label, answer] of Object.entries(finalAnswers)) {
    const calls = [];
    const sleeps = [];
    const domains = [domain("example.com"), domain("www.example.com"), domain("zoran.vercel.app")];
    assert.equal(await publicUrlOf(vercelWith({ domains, config: { "example.com": answer, "www.example.com": false }, calls, sleeps })), "https://www.example.com", label);
    assert.deepEqual(lookedUp(calls), ["example.com", "www.example.com"], label);
    assert.deepEqual(sleeps, [], label);
  }
  const alone = [];
  const domains = [domain("example.com"), domain("zoran.vercel.app")];
  assert.equal(await publicUrlOf(vercelWith({ domains, config: { "example.com": finalAnswers.denied }, sleeps: alone })), "https://zoran.vercel.app");
  assert.deepEqual(alone, []);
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

// When a custom domain is passed over, the publish result says why in `providerMetadata.publicAddressNotes`
// (plain words, the real host names). The notes never touch `status` or `statusMessage`.

const NOT_SET_UP = "example.com is not confirmed as pointing at Vercel yet, so this publish uses zoran.vercel.app in search links instead. Publish again once the DNS is set up.";
const COULD_NOT_ASK = "Couldn't confirm example.com with Vercel, so this publish uses zoran.vercel.app in search links. Publish again to retry.";
const exampleWithVercelApp = [domain("example.com"), domain("zoran.vercel.app")];

test("a custom domain whose DNS is not set up: the publish result says so, and its status and message are untouched", async () => {
  const result = await publishWith({ domains: exampleWithVercelApp, config: { "example.com": true } });
  assert.deepEqual(result.providerMetadata, { publicAddressNotes: [NOT_SET_UP] });
  assert.deepEqual(result.notes, [NOT_SET_UP]);
  assert.equal(result.status, "ready");
  assert.equal(result.statusMessage, "Reachable.");
});

test("a custom domain Vercel could not be asked about: the publish result says so, and the publish still succeeds", async () => {
  const result = await publishWith({ domains: exampleWithVercelApp, config: { "example.com": rateLimited } });
  assert.deepEqual(result.providerMetadata, { publicAddressNotes: [COULD_NOT_ASK] });
  assert.equal(result.status, "ready");
  assert.equal(result.statusMessage, "Reachable.");
});

test("one domain not set up and the next not askable give both notes, naming each host", async () => {
  const domains = [domain("www.example.com"), domain("example.com"), domain("zoran.vercel.app")];
  const result = await publishWith({ domains, config: { "example.com": true, "www.example.com": rateLimited } });
  assert.deepEqual(result.providerMetadata.publicAddressNotes, [
    NOT_SET_UP,
    "Couldn't confirm www.example.com with Vercel, so this publish uses zoran.vercel.app in search links. Publish again to retry.",
  ]);
});

test("a live custom domain, or a site with no custom domain, adds no note", async () => {
  assert.equal("providerMetadata" in await publishWith({ domains: exampleWithVercelApp, config: { "example.com": false } }), false);
  assert.equal("providerMetadata" in await publishWith({ domains: [domain("zoran.vercel.app")] }), false);
});

test("with no vercel.app name there is no switch to explain, so no note", async () => {
  const result = await publishWith({ domains: [domain("example.com")], config: { "example.com": true } });
  assert.equal("providerMetadata" in result, false);
});

test("the notes ride on a publish that is not confirmed ready too, without changing its status or message", async () => {
  const poll = () => json({ readyState: "BUILDING", url: "zoran-1.vercel.app" });
  const result = await publishWith({ domains: exampleWithVercelApp, config: { "example.com": true }, poll });
  assert.equal(result.status, "link-delayed");
  assert.match(result.statusMessage, /has not confirmed this deployment is ready yet/);
  assert.deepEqual(result.providerMetadata, { publicAddressNotes: [NOT_SET_UP] });
  assert.deepEqual(result.notes, [NOT_SET_UP]);
});
