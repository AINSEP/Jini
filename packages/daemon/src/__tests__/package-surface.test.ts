import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const pkg = fileURLToPath(new URL('../../', import.meta.url));
const workspace = new URL('../../../../', import.meta.url).href;
const registryPkg = new URL('../../../registry/package.json', import.meta.url).href;

function runBuiltConsumer({ source }: { source: string }, _optional = {}): string {
  return execFileSync(process.execPath, ['--input-type=module', '--eval', source], {
    cwd: pkg, encoding: 'utf8',
  }).trim();
}

test('built host, JSON store, and catalog exports load without framework or product dependencies', () => {
  const output = runBuiltConsumer({ source: `
    import assert from 'node:assert/strict';
    import { createRequire, registerHooks } from 'node:module';
    import { pathToFileURL } from 'node:url';
    const imports = new Map();
    const hook = registerHooks({ resolve(specifier, context, next) {
      const resolved = next(specifier, context);
      const edge = [specifier, resolved.url];
      imports.set(JSON.stringify(edge), edge);
      return resolved;
    } });
    try {
      const host = '@jini-ai/daemon/host';
      const json = '@jini-ai/daemon/host/store/json';
      const catalog = '@jini-ai/registry/tool-catalog-builder';
      const resolveRegistry = createRequire(${JSON.stringify(registryPkg)}).resolve;
      assert.match(import.meta.resolve(host), /\\/dist\\/host\\/index\\.js$/);
      assert.match(import.meta.resolve(json), /\\/dist\\/host\\/store\\/json\\.js$/);
      const builderUrl = pathToFileURL(resolveRegistry(catalog)).href;
      assert.match(builderUrl, /\\/dist\\/tool-catalog-builder\\/index\\.js$/);
      assert.equal(typeof (await import(host)).createAssistantHost, 'function');
      assert.equal(typeof (await import(json)).createJsonConversationStore, 'function');
      const builder = await import(builderUrl);
      assert.equal(typeof builder.buildToolCatalogQuery, 'function');
      assert.equal(typeof builder.createMemoryCatalogStoreFactory, 'function');
    } finally {
      hook.deregister();
    }
    console.log(JSON.stringify([...imports.values()]));
  ` });
  const imports = JSON.parse(output) as [specifier: string, url: string][];
  expect(imports).not.toEqual([]);
  expect(imports.filter(([specifier]) => /^(?:node:)?(?:electron|express|@jini-ai\/server)(?:\/|$)|^@(?!jini-ai\/)[^/]+\/(?:contracts|desktop|website)(?:\/|$)/i.test(specifier))).toEqual([]);
  expect(imports.filter(([, url]) => !url.startsWith('node:') && !url.startsWith(workspace))).toEqual([]);
});

test('built daemon run services authorize and execute a tool without a consumer core registry', () => {
  const output = runBuiltConsumer({ source: `
    import { createDaemonRunServices, createInMemoryEventLog, createRunLifecycle } from '@jini-ai/daemon';
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const { registry, toolExecutor } = createDaemonRunServices({ lifecycle });
    registry.register({
      descriptor: { id: 'echo' },
      policy: { authorize: () => 'allow' },
      handler: async ({ input, principal }) => ({ input, owner: principal.id }),
    });
    const { run } = await lifecycle.start({ contextRef: 'package-consumer' });
    const result = await toolExecutor.execute({
      principal: { id: 'owner' }, run: { id: run.id }, toolId: 'echo', input: 'hello',
    });
    await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
    console.log(JSON.stringify(result));
  ` });
  expect(JSON.parse(output)).toMatchObject({ status: 'completed', output: { input: 'hello', owner: 'owner' } });
});
