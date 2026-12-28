/**
 * @file Every visible or announced string goes through a host `translate(key, vars)`. Keys are the
 * English text with `{name}` placeholders, so the default just fills them in.
 */

export type SortableTranslate = (key: string, vars?: Record<string, string>) => string;

/** English: fills `{placeholders}` from `vars`. */
export const englishTranslate: SortableTranslate = (key, vars = {}) =>
  key.replace(/\{(\w+)\}/gu, (match, name: string) => vars[name] ?? match);

/**
 * Every key the adapter uses, for hosts that keep a catalog. The menu keys name the generic
 * "group"; a host can map them to its own word ("section").
 */
export const SORTABLE_TRANSLATION_KEYS = [
  'Move up', 'Move down', 'Move to group', 'Reset order', '{name} options', 'More options for {name}',
  'Moved {name}.', 'Moved {name} to {group}.', 'Order reset.',
  'Could not save the move of {name}.', 'Could not save the order reset.',
  'Picked up {name}.', '{name} is over {target}.', '{name} is no longer over a drop target.', 'Dropped {name}.', 'Stopped moving {name}.',
  'To move this, press Space, then use the arrow keys. Press Space again to drop it, or Escape to cancel. Shift+F10 opens more move options.',
  'To move this, press Space, then use the arrow keys. Press Space again to drop it, or Escape to cancel.',
] as const;
