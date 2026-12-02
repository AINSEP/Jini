import { expect, it, vi } from 'vitest';
import { RouteRefusalError } from '@jini-ai/core/errors/route-refusal';
import type { AuthorizeFn } from '@jini-ai/core/contracts/events';
import type { RouteInputContext } from '@jini-ai/core/contracts/server';
import { bindAdminRequestPorts, type AdminRequestHostPorts, type AdminJsonRouteMountOptions } from '../request-ports.js';

type Principal = { id: string; label?: string };
type Response = { principal?: Principal; grant?: AuthorizeFn; kind?: string; written?: unknown };
type Host = { response: Response; request: object; principal: Principal; failure: { message: string }; bodyParser: unknown };
const raw: RouteInputContext = { params: { workspaceId: 'local' }, query: {}, body: {} };
const gate = { message: 'Session required', permission: 'keys.manage' };

/** These are the former host policy cases, exercised with opaque objects and injected writers. */
function fixture({ options = {}, hostOverrides = {} }: { options?: AdminJsonRouteMountOptions<Host>; hostOverrides?: Partial<AdminRequestHostPorts<Host>> } = {}, _optional = {}) {
  const authorize = vi.fn<AuthorizeFn>(async () => ({ allowed: true, reason: 'ok' }));
  const deps = { workspaceId: 'local', authorize };
  const host: AdminRequestHostPorts<Host> = {
    isWorkspaceScoped: ({ path }, _optional = {}) => path.includes(':workspaceId'),
    requestedWorkspaceId: ({ raw }, _optional = {}) => raw.params.workspaceId,
    defaultWorkspaceRefusal: (_required, _optional = {}) => ({ status: 404, body: { error: 'workspace was not found' } }),
    refusal: ({ reply }) => new RouteRefusalError(reply),
    refusalFor: ({ error }) => error instanceof RouteRefusalError ? error : undefined,
    hasPrincipal: ({ res }) => Boolean(res.principal),
    getPrincipal: ({ res }) => { if (!res.principal) throw new Error('missing principal'); return res.principal; },
    recordFacts: vi.fn(),
    requireSession: ({ res, gate }) => { if (res.kind !== 'session') throw new RouteRefusalError({ status: 403, body: { error: gate.message } }); },
    grantAuthorize: vi.fn(({ res }: { res: Response }) => res.grant),
    writeWorkspaceRefusal: vi.fn(({ res, reply }) => { res.written = reply; }),
    writeRefusal: vi.fn(({ res, error }) => { res.written = error.response; }),
    sendFailure: vi.fn(({ res }, copy) => { res.written = copy; }),
    operationFailure: vi.fn(({ res }, copy) => { res.written = copy; }),
    writeReturnedFailure: vi.fn(), requestFacts: vi.fn(),
    missingPrincipal: () => new Error('missing principal'),
    forbidden: ({ permission }) => ({ status: 403, body: { error: 'denied', permission } }),
    ...hostOverrides,
  };
  const binding = bindAdminRequestPorts<Host>({ host });
  const ports = binding.createAdminJsonRoutePorts(options);
  return { host, binding, ports, deps };
}

it('refuses incompatible deferral, credential and same-origin options at registration', () => {
  const { binding } = fixture();
  expect(() => binding.createAdminJsonRoutePorts({ deferMissingPrincipal: true, sessionCredentialOnly: gate })).toThrow(/deferMissingPrincipal.*sessionCredentialOnly/);
  expect(() => binding.createAdminJsonRoutePorts({ authenticateBeforeWorkspace: true, requireSameOrigin: true })).toThrow(/same-origin/);
  expect(() => binding.createAdminJsonRoutePorts({ deferMissingPrincipal: true })).not.toThrow();
  expect(() => binding.createAdminJsonRoutePorts({ sessionCredentialOnly: gate })).not.toThrow();
});

it('rejects foreign and absent workspaces before reading a principal or credential', () => {
  const { ports, deps, host } = fixture({ options: { sessionCredentialOnly: gate } });
  const workspaces: Record<string, string>[] = [{ workspaceId: 'foreign' }, {}];
  for (const params of workspaces) {
    expect(() => ports.workspace({ raw: { ...raw, params }, deps })).toThrow(RouteRefusalError);
  }
  expect(host.recordFacts).not.toHaveBeenCalled();
});

it('runs declared preflight headers first, then the workspace, then the deployment gate', () => {
  const check = vi.fn(() => ({ status: 403, body: 'origin denied' }));
  const afterWorkspace = vi.fn();
  const { ports, deps } = fixture({ options: { preflight: { readHeaders: ['Origin', 'X-Optional'], check }, afterWorkspace } });
  expect(() => ports.workspace({ raw: { ...raw, params: { workspaceId: 'foreign' }, headers: { origin: 'origin', secret: 'hidden' } }, deps })).toThrow(RouteRefusalError);
  expect(check).toHaveBeenCalledWith({ headers: { origin: 'origin' }, deps });
  expect(afterWorkspace).not.toHaveBeenCalled();
});

it('runs afterWorkspace only after workspace admission and can refuse before authentication', () => {
  const afterWorkspace = vi.fn(() => ({ status: 403, body: 'disabled' }));
  const { ports, deps } = fixture({ options: { afterWorkspace } });
  expect(() => ports.workspace({ raw: { ...raw, params: { workspaceId: 'foreign' } }, deps })).toThrow();
  expect(afterWorkspace).not.toHaveBeenCalled();
  expect(() => ports.workspace({ raw, deps })).toThrow();
  expect(afterWorkspace).toHaveBeenCalledOnce();
});

it('can run credential admission before the workspace without skipping either gate', () => {
  const { ports, deps } = fixture({ options: { authenticateBeforeWorkspace: true, sessionCredentialOnly: gate } });
  const foreign = { ...raw, params: { workspaceId: 'foreign' } };
  ports.workspace({ raw: foreign, deps });
  const res: Response = { principal: { id: 'p' }, kind: 'api_key' };
  try { ports.authenticate({ raw: foreign, deps, res }); throw new Error('expected refusal'); }
  catch (error) { expect(error).toMatchObject({ response: { status: 403 } }); }
  res.kind = 'session';
  let refusal: unknown;
  try { ports.authenticate({ raw: foreign, deps, res }); }
  catch (error) { refusal = error; }
  expect(refusal).toBeInstanceOf(RouteRefusalError);
  expect(refusal).toHaveProperty('response.status', 404);
  expect(refusal).toHaveProperty('response.body.error', 'workspace was not found');
});

it('defers only missing principals; authorization fails closed after parsing', async () => {
  const { ports, deps } = fixture({ options: { deferMissingPrincipal: true, authenticateBeforeWorkspace: true } });
  expect(ports.authenticate({ raw: { ...raw, params: {} }, deps, res: {} })).toBeUndefined();
  await expect(ports.authorize({ context: undefined, deps, permission: 'read' })).rejects.toThrow('missing principal');
  expect(deps.authorize).not.toHaveBeenCalled();
});

it('copies each principal and confines grants to the request and guarded permissions', async () => {
  const { ports, deps, host } = fixture({ options: { authorizationByPermission: { direct: 'direct' } } });
  const grant = vi.fn<AuthorizeFn>(async () => ({ allowed: true, reason: 'ok' }));
  const principal = { id: 'p' };
  const first: Response = { principal, grant };
  const second: Response = { principal };
  const a = ports.authenticate({ raw, deps, res: first });
  const b = ports.authenticate({ raw, deps, res: second });
  expect(a).not.toBe(principal); expect(a).not.toBe(b);
  expect(host.recordFacts).toHaveBeenCalledWith({ principal: a, res: first });
  await ports.authorize({ context: a, deps, permission: 'guarded' });
  await ports.authorize({ context: a, deps, permission: 'direct' });
  await ports.authorize({ context: b, deps, permission: 'guarded' });
  expect(grant).toHaveBeenCalledOnce(); expect(deps.authorize).toHaveBeenCalledTimes(2);
  expect(grant).toHaveBeenCalledWith({ principalId: 'p', permission: 'guarded', workspaceId: 'local' });
});

it('a wholly direct mount never reads a grant, but a guarded override does', () => {
  const direct = fixture({ options: { authorization: 'direct' } });
  direct.ports.authenticate({ raw, deps: direct.deps, res: { principal: { id: 'p' } } });
  expect(direct.host.grantAuthorize).not.toHaveBeenCalled();
  const guarded = fixture({ options: { authorization: 'direct', authorizationByPermission: { read: 'guarded' } } });
  guarded.ports.authenticate({ raw, deps: guarded.deps, res: { principal: { id: 'p' } } });
  expect(guarded.host.grantAuthorize).toHaveBeenCalledOnce();
});

it('forwards only supplied entity fields and preserves the host or route denial', async () => {
  const forbidden = vi.fn(() => ({ status: 403, body: 'custom denial' }));
  const { ports, deps } = fixture({ options: { forbidden } });
  deps.authorize.mockResolvedValue({ allowed: false, reason: 'no_grant' });
  await expect(ports.authorize({ context: { id: 'p' }, deps, permission: 'write', entityType: 'post' }, { entityId: '42' })).rejects.toMatchObject({ response: { status: 403, body: 'custom denial' } });
  expect(deps.authorize).toHaveBeenCalledWith({ principalId: 'p', workspaceId: 'local', permission: 'write', entityType: 'post', entityId: '42' });
  expect(forbidden).toHaveBeenCalledWith({ principalId: 'p', permission: 'write', entityType: 'post', entityId: '42', reason: 'no_grant' });
});

it('selects failure copy by this request authorization phase, with per-error precedence', async () => {
  const before = { message: 'before' }, after = { message: 'after' }, claimed = { message: 'claimed' };
  const { ports, deps, host } = fixture({ options: { failureByPhase: { beforeAuthorize: before, afterAuthorize: after }, failureFor: error => error === 'claimed' ? claimed : undefined } });
  const a: Response = { principal: { id: 'p' } }, b: Response = { principal: { id: 'p' } };
  const context = ports.authenticate({ raw, deps, res: a }); ports.authenticate({ raw, deps, res: b });
  await ports.authorize({ context, deps, permission: 'read' });
  ports.onError({ res: a, error: 'failure' }); ports.onError({ res: b, error: 'failure' });
  expect(a.written).toBe(after); expect(b.written).toBe(before);
  ports.onError({ res: a, error: 'claimed' }); expect(a.written).toBe(claimed);
  expect(host.operationFailure).not.toHaveBeenCalled();
});

it('operation-only copy and a bound reporter reach the injected incident writer', () => {
  const { binding, host } = fixture();
  const reporter = { record: vi.fn() };
  const ports = binding.createAdminJsonRoutePorts({ failureCopy: 'operation', failure: { message: 'safe copy' } }, { reporter });
  const res = {}, error = new Error('private');
  ports.onError({ res, error });
  expect(host.operationFailure).toHaveBeenCalledWith({ res, error, reporter }, { message: 'safe copy' });
  expect(host.sendFailure).not.toHaveBeenCalled();
});

it('workspace and route refusals bypass incidents and keep their own writers', () => {
  const failureWriter = vi.fn();
  const { ports, deps, host } = fixture({ options: { workspaceRefusal: () => ({ status: 404 }), failureWriter } });
  const res = {};
  try { ports.workspace({ raw: { ...raw, params: {} }, deps }); }
  catch (error) { ports.onError({ res, error }); }
  expect(host.writeWorkspaceRefusal).toHaveBeenCalledWith({ res, reply: { status: 404 } });
  ports.onError({ res, error: new RouteRefusalError({ status: 403, body: 'refused' }) });
  expect(host.writeRefusal).toHaveBeenCalledOnce();
  expect(failureWriter).not.toHaveBeenCalled(); expect(host.sendFailure).not.toHaveBeenCalled();
});

it('uncaught forwarding rethrows identity and evaluates a claimed failure once', () => {
  const classified = vi.fn(() => ({ message: 'claimed' }));
  const f = fixture({ options: { forwardUncaughtErrors: true, failureFor: classified } });
  f.ports.onError({ res: {}, error: new Error('private') });
  expect(classified).toHaveBeenCalledOnce(); expect(f.host.sendFailure).toHaveBeenCalledOnce();
  const unclaimed = fixture({ options: { forwardUncaughtErrors: true } });
  const error = new Error('unclaimed');
  expect(() => unclaimed.ports.onError({ res: {}, error })).toThrow(error);
});

it('reuses only default workspace ports and installs body-cap writers only when supplied', () => {
  const { binding } = fixture();
  expect(binding.adminPortsFor({ path: '/:workspaceId', options: {} })).toBe(binding.adminJsonRoutePorts);
  expect(binding.adminPortsFor({ path: '/deployment', options: {} })).not.toBe(binding.adminJsonRoutePorts);
  const payloadTooLarge = vi.fn();
  expect(binding.createAdminJsonRoutePorts({ payloadTooLarge }).payloadTooLarge).toBe(payloadTooLarge);
  expect(Object.hasOwn(binding.adminJsonRoutePorts, 'payloadTooLarge')).toBe(false);
});

it('default denials use the injected host copy without leaking absent entity fields', async () => {
  const { ports, deps } = fixture();
  deps.authorize.mockResolvedValue({ allowed: false, reason: 'no_grant' });
  await expect(ports.authorize({ context: { id: 'p' }, deps, permission: 'write' })).rejects.toMatchObject({ response: { status: 403, body: { error: 'denied', permission: 'write' } } });
  expect(deps.authorize).toHaveBeenCalledWith({ principalId: 'p', workspaceId: 'local', permission: 'write' });
});

it('a denied authorization does not advance the failure phase', async () => {
  const { ports, deps } = fixture({ options: { failureByPhase: { beforeAuthorize: { message: 'before' }, afterAuthorize: { message: 'after' } } } });
  const res: Response = { principal: { id: 'p' } };
  const context = ports.authenticate({ raw, res, deps });
  deps.authorize.mockResolvedValue({ allowed: false, reason: 'no_grant' });
  await expect(ports.authorize({ context, deps, permission: 'write' })).rejects.toThrow();
  ports.onError({ res, error: new Error('failure') });
  expect(res.written).toEqual({ message: 'before' });
});

it('route-specific failure and refusal writers retain precedence over incident forwarding', () => {
  const failureWriter = vi.fn(), refusalWriter = vi.fn();
  const { ports, host } = fixture({ options: { failureWriter, refusalWriter, forwardUncaughtErrors: true } });
  const res = {}, error = new Error('private');
  ports.onError({ res, error });
  expect(failureWriter).toHaveBeenCalledWith({ res, error });
  const refusal = new RouteRefusalError({ status: 400, body: 'invalid' });
  ports.onError({ res, error: refusal });
  expect(refusalWriter).toHaveBeenCalledWith({ res, error: refusal });
  expect(failureWriter).toHaveBeenCalledOnce(); expect(host.sendFailure).not.toHaveBeenCalled();
});

it('uses the injected route scope, workspace selector and default refusal envelope', () => {
  const defaultWorkspaceRefusal = vi.fn(() => ({ status: 409, body: { error: 'tenant unavailable' } }));
  const { binding, deps } = fixture({ hostOverrides: {
    isWorkspaceScoped: ({ path }, _optional = {}) => path.includes(':tenantKey'),
    requestedWorkspaceId: ({ raw }, _optional = {}) => raw.params.tenantKey,
    defaultWorkspaceRefusal,
  } });
  const scoped = binding.adminPortsFor({ path: '/tenants/:tenantKey', options: {} });
  expect(scoped).toBe(binding.adminJsonRoutePorts);
  expect(() => scoped.workspace({ raw: { ...raw, params: { tenantKey: 'local', workspaceId: 'ignored' } }, deps })).not.toThrow();
  const res: Response = {};
  try { scoped.workspace({ raw: { ...raw, params: { tenantKey: 'foreign', workspaceId: 'local' } }, deps }); }
  catch (error) { scoped.onError({ res, error }); }
  expect(res.written).toEqual({ status: 409, body: { error: 'tenant unavailable' } });
  expect(defaultWorkspaceRefusal).toHaveBeenCalledWith({ workspaceId: 'local', requested: 'foreign' });
  const unscoped = binding.adminPortsFor({ path: '/:workspaceId', options: {} });
  expect(unscoped).not.toBe(binding.adminJsonRoutePorts);
  expect(() => unscoped.workspace({ raw, deps })).not.toThrow();
  expect(defaultWorkspaceRefusal).toHaveBeenCalledOnce();
});

it('normalizes nullish injected IDs to empty strings and preserves string coercion', () => {
  for (const value of [undefined, null, '', 0]) {
    const { ports, deps, host } = fixture({ hostOverrides: { requestedWorkspaceId: (_required, _optional = {}) => value } });
    const workspaceId = value === 0 ? '0' : '';
    expect(() => ports.workspace({ raw, deps: { ...deps, workspaceId } })).not.toThrow();
    expect(host.recordFacts).not.toHaveBeenCalled();
  }
});

it('keeps mount workspace refusals ahead of the injected default', () => {
  const defaultWorkspaceRefusal = vi.fn();
  const workspaceRefusal = vi.fn(() => ({ status: 410 }));
  const { ports, deps, host } = fixture({ options: { workspaceRefusal }, hostOverrides: { defaultWorkspaceRefusal } });
  const res: Response = {};
  try { ports.workspace({ raw: { ...raw, params: {} }, deps }); }
  catch (error) { ports.onError({ res, error }); }
  expect(workspaceRefusal).toHaveBeenCalledWith({ workspaceId: 'local', requested: '' });
  expect(host.writeWorkspaceRefusal).toHaveBeenCalledWith({ res, reply: { status: 410 } });
  expect(defaultWorkspaceRefusal).not.toHaveBeenCalled();
});
