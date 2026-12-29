import { expandManifest } from '../../../../scripts/lib/exports-map.mjs';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
const manifest = expandManifest(JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')), packageRoot);

function productionSources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const filename = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : productionSources(filename);
    return /\.[cm]?[jt]sx?$/.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name) ? [filename] : [];
  });
}

test('publishes user management from its canonical folder and preserves runtime entries', () => {
  expect(manifest.name).toBe('@jini-ai/user-management');
  expect(manifest.repository.directory).toBe('packages/user-management');
  expect(manifest.jini).toMatchObject({ domain: 'capability', kind: 'user-management' });
  expect(manifest.jini.entries).toEqual({
    '.': 'universal',
    './session-bootstrap': 'universal',
    './server': 'node',
    './admin-http/auth': 'node',
    './react': 'browser',
    './react/testing': 'browser',
    './react/kit': 'browser',
    './react/members/members-i18n': 'browser',
    './admin': 'universal',
    './admin/react': 'browser',
    './admin/adapters/http': 'universal',
    './admin/adapters/memory': 'universal',
    './admin/conformance': 'universal',
    './mail/status/agent-tools': 'universal',
    './mail/status/delivery-agent-tools': 'universal',
    './mail/status/domain-deps': 'universal',
    './mail/status/permissions': 'universal',
    './mail/status/provider-agent-tools': 'universal',
    // K1 route specs (RT-K1-adm-users) and the owner MFA composer: server-neutral admin-http entries.
    './admin-http/http/users': 'universal',
    './admin-http/owner/mfa-deps': 'universal',
    './admin-http/routes/users/assign-role': 'universal',
    './admin-http/routes/users/attach-policy': 'universal',
    './admin-http/routes/users/list-roles': 'universal',
    './admin-http/routes/users/list-policies': 'universal',
    './admin-http/routes/users/list-policy-permissions': 'universal',
    './admin-http/routes/users/remove-policy-permission': 'universal',
    './admin-http/routes/users/create': 'universal',
    './admin-http/routes/users/create-policy': 'universal',
    './admin-http/routes/users/create-role': 'universal',
    './admin-http/routes/users/delete': 'universal',
    './admin-http/routes/users/delete-policy': 'universal',
    './admin-http/routes/users/delete-role': 'universal',
    './admin-http/routes/users/disable': 'universal',
    './admin-http/routes/users/enable': 'universal',
    './admin-http/routes/users/list': 'universal',
    './admin-http/routes/users/reset-password': 'universal',
    './admin-http/routes/users/update': 'universal',
    './admin-http/routes/users/update-policy': 'universal',
    './admin-http/routes/users/update-role': 'universal',
    './admin-http/routes/users/write-policy-permission': 'universal',
    './identity/boot-session-token': 'node',
    './identity/builtin-role-grants': 'universal',
    './identity/permission-grants': 'universal',
    './identity/role-manage-permission': 'universal',
    './identity/user-manage-permission': 'universal',
    './identity/site-key-permission': 'universal',
    './identity/api-key-types': 'universal',
    './identity/api-key-secret': 'node',
    './identity/api-key-service': 'node',
    './identity/owner-reset-env': 'universal',
    './identity/repo.memory': 'universal',
    './identity/user-purge-types': 'universal',
    './identity/sql/user-trash-adapter': 'universal',
    './identity/username-change-ports': 'universal',
    './identity/delete-user-service': 'universal',
    './react/auth/owner-mfa-api': 'browser',
    './react/auth/owner-passkey-api': 'browser',
    './react/auth/owner-recovery-api': 'browser',
    './react/auth/local-owner-signin': 'browser',
    './member-login/oidc-login': 'node',
    './member-login/link-service': 'node',
    './members/auth-mail': 'universal',
    './members/access-resolver': 'node',
    './members/agent-tools': 'universal',
    './members/capability-card': 'universal',
    './members/consent-service': 'universal',
    './members/member-admin-writes': 'universal',
    './members/member-challenge': 'node',
    './members/member-challenge-request': 'node',
    './members/member-credentials': 'node',
    './members/member-sign-in': 'node',
    './members/member-validation': 'universal',
    './members/password-auth': 'node',
    './members/ports': 'universal',
    './members/repo': 'universal',
    './members/repo.sessions': 'universal',
    './members/repo.memory': 'universal',
    './members/subscriber-directory': 'universal',
    './members/trash-member': 'universal',
    './members/types': 'universal',
    './members/write-service': 'node',
    './newsletter/errors': 'universal',
    './newsletter/types': 'universal',
    './newsletter/ports': 'universal',
    './newsletter/campaign': 'universal',
    './newsletter/hooks': 'universal',
    './newsletter/lists': 'universal',
    './newsletter/campaign-write-service': 'universal',
    './newsletter/launch-gate': 'universal',
    './newsletter/repo.memory': 'universal',
    './newsletter/repo': 'universal',
    './newsletter/repo.rows': 'universal',
    './newsletter/repo-subscribers': 'universal',
    './newsletter/repo-sends': 'universal',
    './newsletter/unsubscribe': 'node',
    './newsletter/send-pipeline': 'node',
    './newsletter/data-module-manifest': 'universal',
    // Entries published after the rename; each runtime follows what the entry loads (see package-entries.test.ts).
    './admin-http/http/api-keys': 'universal',
    './admin-http/owner/mfa-routes': 'universal',
    './admin-http/owner/passkey-route-deps': 'universal',
    './admin-http/owner/passkey-routes': 'universal',
    './admin-http/owner/recovery-routes': 'universal',
    './admin-http/routes/api-keys/create-principal': 'universal',
    './admin-http/routes/api-keys/issue': 'universal',
    './admin-http/routes/api-keys/revoke': 'universal',
    './admin-http/routes/api-keys/shared': 'universal',
    './identity/permission-list-tool': 'universal',
    './identity/repo': 'node',
    './identity/repo.authentication': 'node',
    './identity/repo.authorization': 'node',
    './identity/sql/kernel-user-purge': 'universal',
    './identity/sql/kernel-user-trash-store': 'universal',
    './identity/sql/kernel-user-trash-adapter': 'universal',
    './identity/tool-registrations': 'node',
    './identity/user-purge': 'universal',
    './mail/site/capture-clear': 'universal',
    './mail/status/delivery-tool-registrations': 'universal',
    './mail/status/host-bindings': 'universal',
    './mail/status/provider-operations': 'universal',
    './mail/status/provider-tool-registrations': 'universal',
    './mail/status/tool-registrations': 'universal',
    './member-login/credentials': 'universal',
    './member-login/oidc-request': 'node',
    './member-login/providers': 'universal',
    './member-login/ready-providers': 'universal',
    './member-login/unlink-identity': 'node',
    './members/public-member-auth-response': 'universal',
    './members/public-member-response': 'universal',
    './members/tool-registrations': 'universal',
    './newsletter/agent-tools': 'universal',
    './newsletter/confirmation': 'universal',
    './newsletter/delivery/tool-registrations': 'universal',
    './newsletter/delivery/tool-bindings': 'universal',
    './newsletter/http-error-responses': 'universal',
    './newsletter/subscriptions': 'universal',
    './newsletter/tool-registrations': 'universal',
    './newsletter/tool-registrations.deps': 'universal',
    './project-keys/attached-vault': 'universal',
    './project-keys/create-vault': 'universal',
    './project-keys/service': 'universal',
    './project-keys/site-references': 'universal',
    './project-keys/site-sealer': 'universal',
    './project-keys/sql/attachments': 'node',
    './project-keys/tools': 'universal',
    './public-http/routes/mail/feedback': 'universal',
    './public-http/routes/newsletter/confirm': 'universal',
    './public-http/routes/newsletter/unsubscribe': 'universal',
    './react/auth/RecoveryCodesCard': 'browser',
    './react/mail/Email': 'browser',
    './react/mail/EmailProviderTab': 'browser',
    './react/mail/EmailTemplateEditor': 'browser',
    './react/mail/email-view.types': 'browser',
    './react/mail/email.css': 'browser',
    './react/members/api/members-api': 'browser',
    './react/roles/api/roles-api': 'browser',
    './react/users/api/users-api': 'browser',
    './server/sql': 'node',
  });
  expect(Object.keys(manifest.exports).sort()).toEqual(Object.keys(manifest.jini.entries).sort());
  for (const [entry, value] of Object.entries(manifest.exports)) {
    // package-entries.test.ts checks the exported stylesheet.
    if (typeof value === 'string') { expect(value, entry).toMatch(/^\.\/src\/.+\.css$/); continue; }
    const paths = value as { import: string; types: string; default: string };
    expect(paths.types, entry).toBe(paths.import.replace(/\.js$/, '.d.ts'));
    expect(paths.default, entry).toBe(paths.import);
    const stem = paths.import.replace('./dist/', './src/').replace(/\.js$/, '');
    // A React entry that renders JSX (kit.tsx) has a .tsx source; every other entry is plain .ts.
    expect(existsSync(join(packageRoot, `${stem}.ts`)) || existsSync(join(packageRoot, `${stem}.tsx`)), entry).toBe(true);
  }
  expect(existsSync(new URL('../../../identity/package.json', import.meta.url))).toBe(false);
});

test('keeps production sources independent of application code and the retired package name', () => {
  const files = productionSources(join(packageRoot, 'src'));
  expect(files.length).toBeGreaterThan(0);
  for (const filename of files) {
    const source = readFileSync(filename, 'utf8');
    expect(source, filename).not.toContain('@jini-ai/' + 'identity');
  }
}, 60_000);
