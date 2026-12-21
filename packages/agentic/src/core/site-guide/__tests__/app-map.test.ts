import { describe, expect, it } from 'vitest';
import { checkAppMap, createAppMap, type AppMapRoute } from '../app-map.js';
import { createSiteGuide } from '../site-guide.js';

const inputSchema = {
  type: 'object',
  properties: { reportId: { type: 'string' }, format: { enum: ['csv', 'json'] } },
  required: ['reportId'],
  additionalProperties: false,
};

function fixture() {
  const routes: AppMapRoute[] = [
    { id: 'reports', path: '/reports', title: 'Reports' },
    { id: 'report.detail', parentId: 'reports', path: '/reports/:reportId', title: 'Report details' },
  ];
  const tools = [
    { name: 'reports.export', description: 'Export a report', inputSchema, routeIds: ['reports'] },
    { name: 'reports.preview', description: 'Preview a report', inputSchema: true },
    { name: 'account.status', description: 'Read account status', inputSchema: true, routeIds: ['retired'] },
  ];
  const ports = { nav: { list: () => routes }, tools: { list: () => tools } };
  const options = {
    prose: {
      pages: { reports: 'Find and export reports.', former: 'Old page.' },
      tools: { 'reports.export': 'Use for downloads.', 'reports.old': 'Removed tool.' },
    },
    pageTools: { reports: ['reports.export', 'reports.removed'], 'report.detail': ['reports.preview'] },
  };
  return { ports, options, routes, tools };
}

describe('live app map', () => {
  it('serves current pages, children, prose and exact tool schemas through site_guide', async () => {
    const { ports, options, routes, tools } = fixture();
    const appMap = createAppMap(ports, options);
    const guide = createSiteGuide({
      appMap,
      authorize: async () => false,
      facts: { read: async () => ({}) },
    });
    const caller = { principalId: 'reader' };
    const overview = () => guide.run({ caller, operation: 'overview' });
    const explain = async (topic: string) => (await guide.run({ caller, operation: 'explain', topic })).topics[0]!;
    const topics = (await overview()).topics;
    expect(topics.map(topic => topic.title)).toEqual(['App map', 'Reports', 'Report details', 'How this site works']);
    const childId = topics[2]!.id;
    expect((await explain('app-map')).explanation).toContain(`Report details (/reports/:reportId) — topic ${childId}`);
    const page = await explain('app-page-reports');
    expect(page.explanation).toBe(`Path: /reports\nPurpose: Find and export reports.\nChild pages:\n- Report details (/reports/:reportId) — topic ${childId}`);
    expect(page.pointers).toEqual([{
      tool: 'reports.export', label: 'Export a report', explanation: 'Use for downloads.', inputSchema,
    }]);
    const child = await explain(childId);
    expect(child.explanation).toContain('Purpose: (no description yet)');
    expect(child.pointers).toEqual([{ tool: 'reports.preview', label: 'Preview a report', inputSchema: true }]);

    routes.splice(1, 1, { id: 'summary', path: '/summary', title: 'Summary' });
    tools.splice(0, 1);
    expect((await overview()).topics.map(topic => topic.title)).toEqual(['App map', 'Reports', 'Summary', 'How this site works']);
    expect((await explain('app-page-reports')).pointers).toEqual([]);
    await expect(explain(childId)).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('reports drift without requiring prose or a page assignment for runtime discovery', () => {
    const { ports, options } = fixture();
    expect(checkAppMap(ports, options)).toEqual({
      pagesWithoutProse: ['report.detail'],
      proseForMissingPages: ['former'],
      toolsWithoutPage: ['account.status'],
      staleNames: ['reports.old', 'reports.removed', 'retired'],
    });
    expect(checkAppMap(ports).toolsWithoutPage).toEqual(['reports.preview', 'account.status']);
  });
});
