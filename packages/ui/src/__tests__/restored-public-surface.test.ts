import { describe, expect, it } from 'vitest';
import * as ui from '../index.js';
import * as core from '../core.js';
import * as panelKit from '../features/panel-kit/index.js';
import * as query from '../features/panel-kit/fetch-query/index.js';
import { ICON_PATH_DATA } from '../react/components/icon-path-data.js';

describe('restored host entry points', () => {
  it('exposes the same query provider and hooks through panel-kit and the root', () => {
    const names = ['FetchQueryProvider', 'useFetchQuery', 'useFetchMutation', 'useCachedLoader',
      'useInvalidate', 'useFetchQueryScope', 'useCursorPages'] as const;
    for (const name of names) {
      expect(typeof query[name]).toBe('function');
      expect(panelKit[name]).toBe(query[name]);
      expect(ui[name]).toBe(query[name]);
    }
  });

  it('keeps privacy and source helper access through the framework-free entry', () => {
    expect(core.nextStateForDeclineAll).toBe(ui.nextStateForDeclineAll);
    expect(core.nextStateForShareAll).toBe(ui.nextStateForShareAll);
    expect(core.sourceConfigItemHandles({ listBase: 'sources', sourceIds: ['A', 'a'] }))
      .toEqual(['sources-item-a', 'sources-item-a-2']);
  });

  it('exposes icon paths and identifiable filesystem-read failures at the root', () => {
    expect(ui.ICON_PATH_DATA).toBe(ICON_PATH_DATA);
    const cause = new Error('missing file');
    const error = ui.createFileSystemReadError({ action: 'drop', error: cause });
    expect(ui.isFileSystemReadError(error)).toBe(true);
    expect(error.cause).toBe(cause);
    expect(error.message).toBe('drop: Error: missing file');
    expect(ui.FILE_SYSTEM_READ_ERROR_MESSAGE)
      .toBe('Could not read one or more dropped files or folders. Make sure they still exist and try again.');
  });
});
