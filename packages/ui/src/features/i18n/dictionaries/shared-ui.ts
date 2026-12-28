/** English message keys for shared UI components outside the settings dialog. */
export const fileTileMessages = {
  openFile: 'Open file {name}',
  openFolder: 'Open folder {name}',
} as const;

export const activityMessages = {
  title: 'Activity',
  time: 'Time',
  person: 'Person',
  tool: 'Tool',
  outcome: 'Outcome',
  refresh: 'Refresh',
  loading: 'Loading activity…',
  empty: 'No activity recorded.',
  failure: 'Activity could not be loaded.',
  unknownPerson: 'Unknown person',
  unknownTool: 'Unknown tool',
  unknownTime: 'Unknown time',
  phases: {
    requested: 'Requested',
    completed: 'Completed',
    denied: 'Denied',
    'confirmation-denied': 'Confirmation denied',
    'timed-out': 'Timed out',
    cancelled: 'Cancelled',
    failed: 'Failed',
    'unknown-tool': 'Tool unavailable',
    native_tool_used: 'Native tool used',
    tool_gap: 'Tool gap',
  },
} as const;

export const resourceMonitorMessages = {
  title: 'Process monitor',
  close: 'Close',
  empty: 'No processes to display.',
} as const;

export const notificationCountMessages = {
  singular: '{count} notification',
  plural: '{count} notifications',
  capped: '{count}+',
} as const;
