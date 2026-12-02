import { expect, it, vi } from "vitest";
import { completeMemberOidcCallback, completeMemberOidcCallbackRequest, verifyMemberOidcEmailRequest, readOidcCallbackParams, readOidcEmailProof, requireOidcContinuationDelivery, verifyMemberOidcEmailProof } from "../oidc-request.js";
import { completeOidcLogin, openLoginEmailContinuation, sealLoginEmailContinuation, type OidcLoginDeps } from "../oidc-login.js";
import { requestLoginEmailProof, resolveFederatedIdentity, type MemberLoginLinkDeps, type MemberLoginLinkResult } from "../link-service.js";
import type { MemberSignInResult } from "../../members/ports.js";

vi.mock("../oidc-login.js", () => ({ completeOidcLogin: vi.fn(), openLoginEmailContinuation: vi.fn(), sealLoginEmailContinuation: vi.fn() }));
vi.mock("../link-service.js", () => ({ requestLoginEmailProof: vi.fn(), resolveFederatedIdentity: vi.fn() }));

it("admits continuation delivery or raises the fixed login-unavailable refusal", async () => {
  const check = vi.fn(async () => true);
  await expect(requireOidcContinuationDelivery({ check })).resolves.toBeUndefined();
  expect(check).toHaveBeenCalledOnce();
  check.mockResolvedValueOnce(false);
  await expect(requireOidcContinuationDelivery({ check })).rejects.toMatchObject({ code: "LOGIN_UNAVAILABLE" });
  expect(check).toHaveBeenCalledTimes(2);
});

it("checks limits before issuing a bound continuation and rejects extra proof keys", async () => {
  vi.mocked(completeOidcLogin).mockResolvedValue({ identity: { providerId: "p", issuer: "issuer", subject: "subject", email: "a@example.com", emailAuthoritative: false }, startedAt: "now", authenticatedAt: "now", returnPath: "/account" as const });
  vi.mocked(resolveFederatedIdentity).mockResolvedValue({ kind: "email_verification_required", email: "a@example.com", providerId: "p" });
  const calls: string[] = [];
  const result = await completeMemberOidcCallback({ context: { workspaceId: "w", providerId: "p" }, protocol: {} as OidcLoginDeps, links: {} as MemberLoginLinkDeps, browserBinding: () => { calls.push("binding"); return "binding"; }, query: () => { calls.push("query"); return { code: "c", state: "s" }; }, cancelled: () => new Error("cancelled"), userAgent: undefined, ip: "ip", deliveryAllowed: async () => { throw new Error("limited"); }, continuationLocation: () => "location" });
  expect(calls).toEqual(["binding", "query"]);
  expect(requestLoginEmailProof).not.toHaveBeenCalled();
  if (result.kind !== "email_verification_required") throw new Error("expected continuation");
  await expect(result.continueByEmail()).rejects.toThrow("limited");
  expect(sealLoginEmailContinuation).not.toHaveBeenCalled();
  expect(requestLoginEmailProof).not.toHaveBeenCalled();
  expect(() => readOidcEmailProof({ body: { continuation: "c", challengeId: "id", code: "123456", verified: true } })).toThrow();
  expect(() => readOidcCallbackParams({ query: { error: "access_denied" }, cancelled: () => new Error("cancelled") })).toThrow("cancelled");
});

it("does not link a continuation whose browser binding mismatches", async () => {
  vi.mocked(resolveFederatedIdentity).mockClear();
  vi.mocked(openLoginEmailContinuation).mockRejectedValue(new Error("binding mismatch"));
  await expect(verifyMemberOidcEmailProof({ context: { workspaceId: "w", providerId: "p" }, protocol: {} as OidcLoginDeps, links: {} as MemberLoginLinkDeps, browserBinding: "wrong", proof: { continuation: "sealed", challengeId: "id", code: "123456" }, userAgent: undefined, ip: "ip" })).rejects.toThrow("binding mismatch");
  expect(openLoginEmailContinuation).toHaveBeenCalledWith({ deps: {}, input: { workspaceId: "w", providerId: "p", browserBinding: "wrong", continuation: "sealed" } });
  expect(resolveFederatedIdentity).not.toHaveBeenCalled();
});

it("reads link facts only after callback protocol completion and after a proof retry", async () => {
  const order: string[] = [];
  const login = { identity: { providerId: "p", issuer: "issuer", subject: "subject", email: "a@example.com", emailAuthoritative: false }, startedAt: "now", authenticatedAt: "now", returnPath: "/account" as const };
  vi.mocked(completeOidcLogin).mockImplementation(async () => { order.push("protocol"); return login; });
  vi.mocked(resolveFederatedIdentity).mockImplementation(async () => { order.push("link"); return { kind: "email_verification_required", email: "a@example.com", providerId: "p" }; });
  const required = {
    context: { workspaceId: "w", providerId: "p" }, protocol: {} as OidcLoginDeps,
    get links() { order.push("links"); return {} as MemberLoginLinkDeps; },
    get userAgent() { order.push("userAgent"); return "agent"; },
    get ip() { order.push("ip"); return "ip"; },
  };
  const callback = Object.defineProperties({
    context: required.context, protocol: required.protocol, browserBinding: () => "binding", query: () => ({ code: "c", state: "s" }),
    cancelled: () => new Error("cancelled"), deliveryAllowed: async () => {}, continuationLocation: () => "location",
  }, Object.getOwnPropertyDescriptors(required)) as unknown as Parameters<typeof completeMemberOidcCallback>[0];
  await completeMemberOidcCallback(callback);
  expect(order).toEqual(["protocol", "links", "userAgent", "ip", "link"]);
  order.length = 0;
  vi.mocked(openLoginEmailContinuation).mockImplementationOnce(async () => { order.push("proof-refused"); throw new Error("retry"); })
    .mockImplementationOnce(async () => { order.push("proof"); return login; });
  const proof = Object.defineProperties({ context: required.context, protocol: required.protocol, browserBinding: "binding", proof: { continuation: "c", challengeId: "id", code: "123456" } }, Object.getOwnPropertyDescriptors(required)) as Parameters<typeof verifyMemberOidcEmailProof>[0];
  await expect(verifyMemberOidcEmailProof(proof)).rejects.toThrow("retry");
  expect(order).toEqual(["proof-refused"]);
  order.length = 0;
  await verifyMemberOidcEmailProof(proof);
  expect(order).toEqual(["proof", "links", "userAgent", "ip", "link"]);
});

it("parses the callback query strictly, refusing provider errors, missing, empty or oversized values", () => {
  const cancelled = () => new Error("cancelled");
  expect(readOidcCallbackParams({ query: { code: "c", state: "s", extra: "ignored" }, cancelled })).toEqual({ code: "c", state: "s" });
  const refused: Array<Record<string, unknown>> = [
    { error: "server_error", code: "c", state: "s" }, { code: ["c"], state: "s" }, { code: "c", state: 1 },
    { code: "", state: "s" }, { code: "c".repeat(4097), state: "s" }, { code: "c", state: "" }, { code: "c", state: "s".repeat(16385) },
  ];
  for (const query of refused) expect(() => readOidcCallbackParams({ query, cancelled })).toThrow(expect.objectContaining({ code: "LOGIN_INVALID" }));
  expect(readOidcCallbackParams({ query: { code: "c".repeat(4096), state: "s".repeat(16384) }, cancelled }).code).toHaveLength(4096);
});

it("reads exactly the three proof fields and bounds each one", () => {
  const body = { continuation: "sealed", challengeId: "id", code: "123456" };
  expect(readOidcEmailProof({ body })).toEqual(body);
  const refused: unknown[] = [null, "text", [body], { continuation: "sealed", challengeId: "id" },
    { ...body, continuation: "" }, { ...body, continuation: "x".repeat(8193) }, { ...body, continuation: 5 },
    { ...body, challengeId: "x".repeat(256) }, { ...body, code: "12345" }, { ...body, code: 123456 }, { ...body, code: "12345a" }];
  for (const value of refused) expect(() => readOidcEmailProof({ body: value })).toThrow(expect.objectContaining({ code: "LOGIN_INVALID" }));
  expect(readOidcEmailProof({ body: { ...body, continuation: "x".repeat(8192), challengeId: "y".repeat(255) } }).challengeId).toHaveLength(255);
});

it("continues by email: seals the bound login, issues the proof and builds the continuation location", async () => {
  const login = { identity: { providerId: "p", issuer: "issuer", subject: "subject", email: "a@example.com", emailAuthoritative: false }, startedAt: "t0", authenticatedAt: "t1", returnPath: "/account" as const, connectMemberId: "m1" };
  vi.mocked(completeOidcLogin).mockResolvedValue(login);
  vi.mocked(resolveFederatedIdentity).mockResolvedValue({ kind: "email_verification_required", email: "a@example.com", providerId: "p" });
  vi.mocked(sealLoginEmailContinuation).mockResolvedValue("sealed-continuation");
  vi.mocked(requestLoginEmailProof).mockResolvedValue({ challengeId: "challenge-1" } as Awaited<ReturnType<typeof requestLoginEmailProof>>);
  const protocol = {} as OidcLoginDeps;
  const links = {} as MemberLoginLinkDeps;
  const delivered: unknown[] = [];
  const located: unknown[] = [];
  const result = await completeMemberOidcCallback({ context: { workspaceId: "w", providerId: "p" }, protocol, links, browserBinding: () => "binding",
    query: () => ({ code: "c", state: "s" }), cancelled: () => new Error("cancelled"), userAgent: "agent", ip: "ip",
    deliveryAllowed: async (input) => { delivered.push(input); }, continuationLocation: (input) => { located.push(input); return "/signin#next"; } });
  expect(resolveFederatedIdentity).toHaveBeenLastCalledWith({ deps: links, input: { workspaceId: "w", identity: login.identity, startedAt: "t0", connectMemberId: "m1", userAgent: "agent", ip: "ip" } });
  if (result.kind !== "email_verification_required") throw new Error("expected continuation");
  expect(await result.continueByEmail()).toEqual({ browserBinding: "binding", location: "/signin#next" });
  expect(delivered).toEqual([{ email: "a@example.com" }]);
  expect(sealLoginEmailContinuation).toHaveBeenLastCalledWith({ deps: protocol, input: { workspaceId: "w", providerId: "p", browserBinding: "binding" }, login });
  expect(requestLoginEmailProof).toHaveBeenLastCalledWith({ deps: links, input: { workspaceId: "w", email: "a@example.com" } });
  expect(located).toEqual([{ providerId: "p", challengeId: "challenge-1", continuation: "sealed-continuation" }]);
});

it("returns a signed-in link result directly and forwards a connect intent, without a user agent, with the email proof", async () => {
  const login = { identity: { providerId: "p", issuer: "issuer", subject: "subject", email: "a@example.com", emailAuthoritative: true }, startedAt: "t0", authenticatedAt: "t1", returnPath: "/account" as const, connectMemberId: "m2" };
  const signedIn: MemberLoginLinkResult = { kind: "signed_in", result: {} as MemberSignInResult };
  vi.mocked(completeOidcLogin).mockResolvedValue(login);
  vi.mocked(resolveFederatedIdentity).mockResolvedValue(signedIn);
  const result = await completeMemberOidcCallback({ context: { workspaceId: "w", providerId: "p" }, protocol: {} as OidcLoginDeps, links: {} as MemberLoginLinkDeps,
    browserBinding: () => "binding", query: () => ({ code: "c", state: "s" }), cancelled: () => new Error("cancelled"), userAgent: undefined, ip: "ip",
    deliveryAllowed: async () => {}, continuationLocation: () => "unused" });
  expect(result).toBe(signedIn);
  vi.mocked(openLoginEmailContinuation).mockResolvedValue(login);
  await verifyMemberOidcEmailProof({ context: { workspaceId: "w", providerId: "p" }, protocol: {} as OidcLoginDeps, links: {} as MemberLoginLinkDeps,
    browserBinding: "binding", proof: { continuation: "c", challengeId: "id", code: "123456" }, userAgent: undefined, ip: "ip" });
  expect(resolveFederatedIdentity).toHaveBeenLastCalledWith({ deps: {}, input: { workspaceId: "w", identity: login.identity, startedAt: "t0",
    connectMemberId: "m2", emailProof: { challengeId: "id", code: "123456" }, ip: "ip" } });
});

it('completes the request before exposing lazy session and analytics writers', async () => {
  const calls: string[] = [];
  const login = { identity: { providerId: 'p', issuer: 'issuer', subject: 'subject', email: 'a@example.com', emailAuthoritative: true }, startedAt: 't0', authenticatedAt: 't1', returnPath: '/account' as const };
  const result = { rawSessionToken: 'raw-session', session: { expiresAt: 'expiry' } } as MemberSignInResult;
  vi.mocked(completeOidcLogin).mockImplementation(async () => { calls.push('protocol'); return login; });
  vi.mocked(resolveFederatedIdentity).mockImplementation(async () => { calls.push('link'); return { kind: 'signed_in', result }; });
  const sessionCookie = vi.fn(() => 'host-cookie'); const announce = vi.fn();
  const outcome = await completeMemberOidcCallbackRequest({ readProtocol: () => { calls.push('readProtocol'); return {} as OidcLoginDeps; },
    readContext: async () => { calls.push('context'); return { workspaceId: 'w', providerId: 'p' }; },
    readBrowserBinding: () => { calls.push('binding'); return 'browser'; },
    readLinks: () => { calls.push('links'); return {} as MemberLoginLinkDeps; },
    readUserAgent: () => { calls.push('agent'); return 'agent'; }, readIp: () => { calls.push('ip'); return 'ip'; },
    query: () => { calls.push('query'); return { code: 'c', state: 's' }; }, cancelled: () => new Error('cancelled'),
    deliveryAllowed: async () => {}, continuationLocation: () => 'unused', sessionCookie, announce,
  });
  expect(calls).toEqual(['context', 'binding', 'readProtocol', 'query', 'protocol', 'links', 'agent', 'ip', 'link']);
  expect(sessionCookie).not.toHaveBeenCalled(); expect(announce).not.toHaveBeenCalled();
  if (outcome.kind !== 'signed_in') throw new Error('expected signed-in outcome');
  expect(outcome.sessionCookie()).toBe('host-cookie');
  expect(sessionCookie).toHaveBeenCalledWith({ rawToken: 'raw-session', expiresAtIso: 'expiry' });
  outcome.announce(); expect(announce).toHaveBeenCalledWith(result);
});

it('does not parse browser proof or contact the protocol when the live context refuses', async () => {
  const failure = new Error('context refused');
  const readBrowserBinding = vi.fn(); const readLinks = vi.fn();
  vi.mocked(completeOidcLogin).mockClear();
  await expect(completeMemberOidcCallbackRequest({ readProtocol: vi.fn(),
    readContext: async () => { throw failure; }, readBrowserBinding, readLinks, readUserAgent: vi.fn(), readIp: vi.fn(),
    query: vi.fn(), cancelled: vi.fn(), deliveryAllowed: vi.fn(), continuationLocation: vi.fn(), sessionCookie: vi.fn(), announce: vi.fn(),
  })).rejects.toBe(failure);
  expect(readBrowserBinding).not.toHaveBeenCalled(); expect(readLinks).not.toHaveBeenCalled();
  expect(completeOidcLogin).not.toHaveBeenCalled();
});

it('keeps email proof retries free of session, member and analytics writes until verified', async () => {
  const login = { identity: { providerId: 'p', issuer: 'issuer', subject: 'subject', email: 'a@example.com', emailAuthoritative: true }, startedAt: 't0', authenticatedAt: 't1', returnPath: '/account' as const };
  const result = { rawSessionToken: 'raw', session: { expiresAt: 'expiry' } } as MemberSignInResult;
  vi.mocked(openLoginEmailContinuation).mockReset().mockRejectedValueOnce(new Error('wrong proof')).mockResolvedValue(login);
  vi.mocked(resolveFederatedIdentity).mockReset().mockResolvedValue({ kind: 'signed_in', result });
  const sessionCookie = vi.fn(() => 'cookie'); const announce = vi.fn(); const member = vi.fn(() => ({ id: 'public' }));
  const required = { readProtocol: () => ({} as OidcLoginDeps), readContext: async () => ({ workspaceId: 'w', providerId: 'p' }),
    readBrowserBinding: () => 'browser', readLinks: () => ({} as MemberLoginLinkDeps), readUserAgent: () => undefined, readIp: () => 'ip',
    proof: { continuation: 'sealed', challengeId: 'challenge', code: '123456' }, sessionCookie, announce, member };
  await expect(verifyMemberOidcEmailRequest(required)).rejects.toThrow('wrong proof');
  expect(resolveFederatedIdentity).not.toHaveBeenCalled();
  const outcome = await verifyMemberOidcEmailRequest(required);
  expect(sessionCookie).not.toHaveBeenCalled(); expect(announce).not.toHaveBeenCalled(); expect(member).not.toHaveBeenCalled();
  if (outcome.kind !== 'signed_in') throw new Error('expected signed-in outcome');
  expect(outcome.sessionCookie()).toBe('cookie'); outcome.announce(); expect(outcome.member()).toEqual({ id: 'public' });
  expect(member).toHaveBeenCalledWith(result); expect(announce).toHaveBeenCalledWith(result);
  expect(sessionCookie).toHaveBeenCalledWith({ rawToken: 'raw', expiresAtIso: 'expiry' });
  vi.mocked(resolveFederatedIdentity).mockResolvedValueOnce({ kind: 'email_verification_required', email: 'a@example.com', providerId: 'p' });
  expect(await verifyMemberOidcEmailRequest(required)).toEqual({ kind: 'email_verification_required' });
  expect(sessionCookie).toHaveBeenCalledTimes(1); expect(announce).toHaveBeenCalledTimes(1); expect(member).toHaveBeenCalledTimes(1);
});

for (const flow of ['callback', 'email'] as const) {
  it.each(['context', 'binding'] as const)(`${flow} refuses at %s before reading the protocol or link ports`, async refusal => {
    const failure = new Error(refusal);
    const calls: string[] = [];
    const readProtocol = vi.fn(() => { throw new Error('protocol read too early'); });
    const readLinks = vi.fn();
    const required = { readProtocol, readLinks,
      readContext: async () => { calls.push('context'); if (refusal === 'context') throw failure; return { workspaceId: 'w', providerId: 'p' }; },
      readBrowserBinding: () => { calls.push('binding'); throw failure; },
      readUserAgent: vi.fn(), readIp: vi.fn(), sessionCookie: vi.fn(), announce: vi.fn(),
    };
    const pending = flow === 'callback' ? completeMemberOidcCallbackRequest({ ...required,
      query: vi.fn(), cancelled: vi.fn(), deliveryAllowed: vi.fn(), continuationLocation: vi.fn(),
    }) : verifyMemberOidcEmailRequest({ ...required, proof: { continuation: 'sealed', challengeId: 'id', code: '123456' }, member: vi.fn() });
    await expect(pending).rejects.toBe(failure);
    expect(calls).toEqual(refusal === 'context' ? ['context'] : ['context', 'binding']);
    expect(readProtocol).not.toHaveBeenCalled(); expect(readLinks).not.toHaveBeenCalled();
  });
}

it('reads the email protocol after live context and browser binding and before opening the proof', async () => {
  const calls: string[] = [];
  const protocol = {} as OidcLoginDeps;
  vi.mocked(openLoginEmailContinuation).mockImplementationOnce(async ({ deps }) => {
    expect(deps).toBe(protocol); calls.push('open'); throw new Error('proof refused');
  });
  await expect(verifyMemberOidcEmailRequest({
    readContext: async () => { calls.push('context'); return { workspaceId: 'w', providerId: 'p' }; },
    readBrowserBinding: () => { calls.push('binding'); return 'browser'; },
    readProtocol: () => { calls.push('readProtocol'); return protocol; },
    readLinks: vi.fn(), readUserAgent: vi.fn(), readIp: vi.fn(), sessionCookie: vi.fn(), announce: vi.fn(), member: vi.fn(),
    proof: { continuation: 'sealed', challengeId: 'id', code: '123456' },
  })).rejects.toThrow('proof refused');
  expect(calls).toEqual(['context', 'binding', 'readProtocol', 'open']);
});
