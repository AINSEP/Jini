import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import * as sortable from '../index.js';
import { useSortableNav } from '../react/context.js';
import { SortableGroup, SortableGroups, SortableItem } from '../react/index.js';

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

let commit: ReturnType<typeof useSortableNav>['commit'];
function CaptureCommit() {
  commit = useSortableNav().commit;
  return <h2>Work</h2>;
}

function renderList(onOrderChange: () => unknown) {
  render(<SortableGroups order={sortable.emptySortableOrder()} label="Pages" onOrderChange={onOrderChange}>
    <SortableGroup id="work" label="Work" header={<CaptureCommit />}>
      <SortableItem id="inbox" label="Inbox"><a href="/inbox">Inbox</a></SortableItem>
      <SortableItem id="tasks" label="Tasks"><a href="/tasks">Tasks</a></SortableItem>
    </SortableGroup>
  </SortableGroups>);
}

const move = (name: string, key = 'ArrowDown') => fireEvent.keyDown(screen.getByRole('link', { name }), { key, altKey: true });
/** Lets promise reactions run, then the frame that fills the live region. */
const settle = () => act(async () => { await new Promise((done) => requestAnimationFrame(() => done(undefined))); });
const status = () => document.querySelector('[data-part="status"]')?.textContent;

it.each([
  ['nothing', () => undefined],
  ['a plain value', () => 7],
])('announces a move at once when the host returns %s', async (_name, onOrderChange) => {
  renderList(onOrderChange);
  move('Inbox');
  await settle();
  expect(status()).toBe('Moved Inbox.');
});

it('waits for the host save to commit before announcing the move', async () => {
  const save = deferred();
  renderList(() => save.promise);
  move('Inbox');
  await settle();
  expect(status()).toBe('');
  save.resolve();
  await settle();
  expect(status()).toBe('Moved Inbox.');
});

it('says the save failed when the host promise rejects', async () => {
  const save = deferred();
  renderList(() => save.promise);
  move('Inbox');
  save.reject(new Error('offline'));
  await settle();
  expect(status()).toBe('Could not save the move of Inbox.');
});

it('says a reset could not be saved', async () => {
  renderList(() => Promise.reject(new Error('offline')));
  act(() => commit({ type: 'reset' }, { kind: 'group', id: 'work' }));
  await settle();
  expect(status()).toBe('Could not save the order reset.');
});

it('does not announce an overtaken success after a newer move', async () => {
  const first = deferred();
  const second = deferred();
  const onOrderChange = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  renderList(onOrderChange);
  move('Inbox');
  move('Tasks', 'ArrowUp');
  second.resolve();
  await settle();
  expect(status()).toBe('Moved Tasks.');
  first.resolve();
  await settle();
  expect(status()).toBe('Moved Tasks.');
});

it('still says an earlier save failed after a newer move', async () => {
  const first = deferred();
  const onOrderChange = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(undefined);
  renderList(onOrderChange);
  move('Inbox');
  move('Tasks', 'ArrowUp');
  first.reject(new Error('offline'));
  await settle();
  expect(status()).toBe('Could not save the move of Inbox.');
});
