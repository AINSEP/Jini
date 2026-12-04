import { mountReferenceRenderer } from './renderer-root.js';
import { McpUiOfficialSwapLab } from './McpUiOfficialSwapLab.js';
import './remixicon.css';
import './styles.css';

/** Entry point for `verify-mcpui-swap.html` — see that file's own comment for why it's standalone. */
mountReferenceRenderer({ app: <McpUiOfficialSwapLab />, title: 'The MCP UI verification page could not open.' });
