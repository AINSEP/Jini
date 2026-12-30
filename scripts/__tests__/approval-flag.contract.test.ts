/**
 * `descriptor.requiresConfirmation` parks a call until an `ExecutionDelegate` answers it. The assistant
 * executor has none, so a built-in registration that sets the flag there waits with no card on screen.
 * Every file that sets it is named here with why; a new one fails until it has a delegate to answer it
 * (or, better, declares an approval policy and leaves the flag off).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';
import { REPO_ROOT } from '../lib/walk-imports.js';

const ALLOWED: Readonly<Record<string, { sites: number; why: string }>> = {
  'packages/canvas/src/registrations.ts': { sites: 1, why: 'library tools for a host that brings its own delegate' },
  'packages/chat/src/core/agentic/chat-capabilities.ts': { sites: 1, why: 'browser capability declaration; the projection that mounts it asks' },
  'packages/cms/src/media/site-generation/tool-registrations.ts': { sites: 1, why: 'paid generation must not run unasked' },
  'packages/daemon/src/core/chat-behavior-settings.ts': { sites: 1, why: 'daemon tool for a host with a delegate' },
  'packages/daemon/src/frontend-capability-tools.ts': { sites: 2, why: 'projects what the page capability declares' },
  'packages/daemon/src/host/run-tool-approval.ts': { sites: 1, why: 'is itself the approval card for a remote call' },
  'packages/daemon/src/http/routine-tools.ts': { sites: 1, why: 'daemon tool for a host with a delegate' },
  'packages/http-kit/src/local-access-settings.ts': { sites: 2, why: 'a settings write description, not a tool registration' },
  'packages/observability/src/tool-registrations.ts': { sites: 1, why: 'clearing traces deliberately waits for a person' },
  'packages/office/src/slides/tools.ts': { sites: 1, why: 'library tools for a host that brings its own delegate' },
  'packages/office/src/spreadsheets/tools.ts': { sites: 1, why: 'library tools for a host that brings its own delegate' },
  'packages/plugins/src/host/tool-contributions.ts': { sites: 3, why: 'the host approval wrapper replaces the flag' },
  'packages/theming/src/server/tools.ts': { sites: 1, why: 'theme removal deliberately stays with the owner' },
};

/** A property set to anything but `false`; destructuring it away (`: _name`) sets nothing. */
const SETS_FLAG = /\brequiresConfirmation:(?!\s*(?:false\b|_))/g;

function sources(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return /^(node_modules|dist|__tests__|test|fixtures)$/.test(entry.name) ? [] : sources(path);
    return /\.(ts|tsx|mjs)$/.test(entry.name) && !/\.(test|d)\./.test(entry.name) ? [path] : [];
  });
}

it('no built-in registration sets requiresConfirmation outside the files that have an answer for it', () => {
  const found = Object.fromEntries(sources(join(REPO_ROOT, 'packages')).flatMap(path => {
    const sites = readFileSync(path, 'utf8').match(SETS_FLAG)?.length ?? 0;
    return sites ? [[relative(REPO_ROOT, path), sites]] : [];
  }));
  expect(found).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([file, { sites }]) => [file, sites])));
});
