import type { Ref } from 'react';
import { mediaRowHandles } from '../../rules.js';
import type { MediaCardProps } from './MediaCard.hooks.js';
import { distinctRowNames } from "../../../core/distinct-row-names.js";
export interface MediaGridProps {
  readonly gridRef?: Ref<HTMLDivElement>;
  readonly actions: readonly Omit<MediaCardProps, 'api'>[];
  readonly api: MediaCardProps['api'];
  readonly busy?: boolean;
  readonly folderDrag?: boolean;
  readonly emptyLabel?: string | undefined;
}
export function useMediaGrid(props: MediaGridProps, _optional: Record<string, never> = {}) {
  const handles = mediaRowHandles({ media: props.actions.map(action => action.item) });
  const names = distinctRowNames({ rows: props.actions, id: action => action.item.id, name: action => action.item.title });
  return { className: props.actions.length ? 'jini-media-grid' : 'jini-media-grid-empty', ...props, actions: props.actions.map((action, index) => ({ ...action, handleBase: handles[index]!, buttonName: names.get(action.item.id)! })) };
}
