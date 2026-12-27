/** Switch names a person sees for each native capability (the host's settings use the same words). */
export const NATIVE_CAPABILITY_LABELS: Readonly<Record<string, string>> = {
  shell: 'Bash/shell', fileWrite: 'File edit/write', userMcp: 'Your MCP servers', subagents: 'Subagents/Task',
  userSettings: 'Your skills and settings', web: 'Web fetch/search', workflows: 'Workflows', loginEnvironment: 'Your shell environment',
};
