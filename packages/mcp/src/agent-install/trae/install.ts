import path from 'node:path';
import type { InstallPlan } from '../install.js';
import type { PlannerArgs } from '../planner-shared.js';
import { jsonEntry, editorUserDir } from '../planner-shared.js';

export const planTraeInstall: (args: PlannerArgs) => InstallPlan = ({ spec, ctx: { home, platform, serverName }, appData }) =>
    ({ kind: 'json', slug: 'trae', configPath: path.join(editorUserDir({ app: 'Trae', home, platform, suppliedAppData: appData }), 'mcp.json'),
      keyPath: ['mcpServers'], serverKey: serverName, entry: jsonEntry(spec) });
