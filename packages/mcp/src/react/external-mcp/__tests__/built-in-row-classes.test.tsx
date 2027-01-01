// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ExternalMcpSourcesSection } from '../ExternalMcpSourceRow.js';

afterEach(cleanup);

const t = (value: string) => value;
type Props = Parameters<typeof ExternalMcpSourcesSection>[0];

function section(loading: boolean) {
  const list = { loading, sources: [{ id: 'built-in', label: 'Site tools', enabled: true, fields: {} }], testResults: {}, isPending: () => false };
  const hooks = { useExternalMcpDriftCopyHook: () => t, useConnect: () => ({ state: { phase: 'idle' } }) };
  const deps = { isBuiltInExternalMcpSource: () => true, buildExternalMcpFieldSpecs: () => [], parseSavedToolNames: () => [],
    sourceDisplayLabel: () => 'Site tools', externalMcpNeedsSignIn: () => false, EXTERNAL_MCP_PRODUCT_VARS: { productName: 'Host' } };
  return <ExternalMcpSourcesSection {...{ list, hooks, deps, kit: { InfoTip: () => null }, cardHandles: ['built-in'], t, tDrift: t, onRequestRemove: () => {} } as unknown as Props} />;
}

const classOf = (element: Element | null | undefined) => element?.className;

it('draws the built-in row and the list with the class names the shared stylesheet styles', () => {
  const view = render(section(true));
  expect(screen.getByRole('status').className).toBe('jini-ui-source-config-list-loading');

  view.rerender(section(false));
  const card = screen.getByRole('region', { name: 'Site tools' });
  expect(classOf(card.parentElement?.closest('.jini-ui-source-config-list-items'))).toBe('jini-ui-source-config-list-items');
  expect(classOf(card)).toBe('jini-ui-source-config-item-card external-mcp-builtin-card');
  expect(classOf(card.firstElementChild)).toBe('jini-ui-source-config-item-card-head');
  expect(classOf(screen.getByRole('checkbox').parentElement)).toBe('jini-ui-source-config-item-card-enabled-toggle');
  expect(classOf(screen.getByText('Site tools'))).toBe('jini-ui-source-config-item-card-label');
  expect(classOf(screen.getByText('Built-in'))).toContain('jini-source-config-item-card-trust-badge');
});
