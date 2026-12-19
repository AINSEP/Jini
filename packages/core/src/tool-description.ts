import type { AgentToolDefinition } from './agent-tools.js';
import type { ToolDescriptor } from './tool-registry.js';

const MAX_PURPOSE_LENGTH = 160;
const SECTIONS = ['Use when', "Don't use when", 'Arguments', 'Returns', 'Side effects', 'Fails when'] as const;
const SECTION_HEADER = new RegExp(`^\\s*(${SECTIONS.join('|')}):[ \\t]*`, 'gm');

/** Identifies missing or empty sections, plus duplicate or out-of-order headings. */
function descriptionIssues(description: string): string[] {
  const headings = [...description.matchAll(SECTION_HEADER)];
  const issues: string[] = [];
  if (!description.slice(0, headings[0]?.index).trim()) issues.push('missing opening sentence');
  for (const section of SECTIONS) {
    const index = headings.findIndex(heading => heading[1] === section);
    const heading = headings[index];
    if (!heading || !description.slice(heading.index + heading[0].length, headings[index + 1]?.index).trim()) {
      issues.push(`missing or empty "${section}" section`);
    }
  }
  const order = headings.map(heading => SECTIONS.findIndex(section => section === heading[1]));
  if (order.some((index, at) => at > 0 && index <= order[at - 1]!)) {
    issues.push(`sections must occur once, in order: ${SECTIONS.join(', ')}`);
  }
  return issues;
}

/** Reports authoring issues without changing the tool or rejecting its registration. */
export function checkToolDescription({ purpose, description }: {
  readonly purpose?: unknown;
  readonly description?: unknown;
}): readonly string[] {
  const issues = descriptionIssues(typeof description === 'string' ? description : '');
  if (typeof purpose !== 'string' || !purpose.trim()) return ['missing purpose', ...issues];
  if ([...purpose].length > MAX_PURPOSE_LENGTH) return [`purpose exceeds ${MAX_PURPOSE_LENGTH} characters`, ...issues];
  return issues;
}

/** Checks a new declaration and preserves its existing catalog or descriptor shape. */
export function defineTool<Tool extends (AgentToolDefinition | ToolDescriptor) & {
  purpose: string;
  description: string;
}>(tool: Tool): Tool {
  const issues = checkToolDescription(tool);
  if (issues.length) {
    const id = 'id' in tool ? tool.id : tool.name;
    throw new Error(`Tool "${id}": ${issues.join('; ')}`);
  }
  return tool;
}
