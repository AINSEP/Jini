import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { DragEvent } from 'react';
import { expect, it, vi } from 'vitest';
import { useFileDropTarget } from '../useFileDropTarget.js';

function transfer(files: File[] = [], types = ['Files']) {
  const webkitGetAsEntry = vi.fn();
  const getAsFile = vi.fn();
  return { types, files, dropEffect: 'move', items: [{ webkitGetAsEntry, getAsFile }] };
}

function drag(dataTransfer: ReturnType<typeof transfer>, currentTarget = document.createElement('div'), relatedTarget: Node | null = null) {
  return {
    dataTransfer, currentTarget, relatedTarget, preventDefault: vi.fn(), stopPropagation: vi.fn(),
  } as unknown as DragEvent<Element>;
}

it('captures native drops and delivers the original order synchronously without directory access', () => {
  const files = [new File(['b'], 'b.txt'), new File(['a'], 'a.txt')];
  const dataTransfer = transfer(files);
  const upload = vi.fn();
  const childDrop = vi.fn();
  function Target() {
    const handlers = useFileDropTarget(upload, { mode: 'native-files' });
    return <div onDragEnterCapture={handlers.onDragEnter} onDragOverCapture={handlers.onDragOver}
      onDragLeaveCapture={handlers.onDragLeave} onDropCapture={handlers.onDrop}>
      <div data-testid="child" onDrop={childDrop} />
    </div>;
  }
  render(<Target />);
  const child = screen.getByTestId('child');
  expect(fireEvent.dragEnter(child, { dataTransfer })).toBe(false);
  expect(fireEvent.dragOver(child, { dataTransfer })).toBe(false);
  expect(dataTransfer.dropEffect).toBe('copy');
  expect(fireEvent.drop(child, { dataTransfer })).toBe(false);
  expect(childDrop).not.toHaveBeenCalled();
  expect(upload).toHaveBeenCalledExactlyOnceWith(files);
  expect(upload.mock.calls[0]![0]).not.toBe(files);
  expect(dataTransfer.items[0]!.webkitGetAsEntry).not.toHaveBeenCalled();
  expect(dataTransfer.items[0]!.getAsFile).not.toHaveBeenCalled();
});

it('ignores internal drags, handles over without enter, and resets after an empty native drop or at the window', () => {
  const upload = vi.fn();
  const { result } = renderHook(() => useFileDropTarget(upload, { mode: 'native-files' }));
  const internal = drag(transfer([], ['text/plain', 'text/html']));
  const file = drag(transfer());
  act(() => result.current.onDragOver(file));
  expect(result.current.draggingFiles).toBe(true);
  act(() => {
    result.current.onDragEnter(internal);
    result.current.onDragOver(internal);
    result.current.onDragLeave(internal);
    result.current.onDrop(internal);
  });
  expect(internal.preventDefault).not.toHaveBeenCalled();
  expect(internal.stopPropagation).not.toHaveBeenCalled();
  expect(internal.dataTransfer.dropEffect).toBe('move');
  expect(result.current.draggingFiles).toBe(true);
  act(() => result.current.onDrop(file));
  expect(file.stopPropagation).toHaveBeenCalledOnce();
  expect(result.current.draggingFiles).toBe(false);
  expect(upload).not.toHaveBeenCalled();
  expect(result.current.busy).toBe(false);
  act(() => result.current.onDragOver(file));
  fireEvent.drop(window, { dataTransfer: transfer([], ['text/plain']) });
  expect(result.current.draggingFiles).toBe(true);
  fireEvent.drop(window, { dataTransfer: transfer() });
  expect(result.current.draggingFiles).toBe(false);
  act(() => result.current.onDragOver(file));
  act(() => window.dispatchEvent(new Event('dragend')));
  expect(result.current.draggingFiles).toBe(false);
});

it('awaits a native upload and consumes overlapping drops before React renders busy', async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const upload = vi.fn().mockReturnValueOnce(pending);
  const file = new File(['content'], 'first.txt');
  const later = new File([], 'later.txt');
  const first = drag(transfer([file]));
  const overlapping = drag(transfer([later]));
  const { result } = renderHook(() => useFileDropTarget(upload, { mode: 'native-files' }));
  let completion: void | Promise<void>;
  const settled = vi.fn();

  act(() => result.current.onDragEnter(first));
  expect(result.current.draggingFiles).toBe(true);
  act(() => {
    completion = result.current.onDrop(first);
    result.current.onDragEnter(overlapping);
    result.current.onDragOver(overlapping);
    result.current.onDrop(overlapping);
  });
  void Promise.resolve(completion!).then(settled);
  await Promise.resolve();
  expect(result.current.busy).toBe(true);
  expect(result.current.draggingFiles).toBe(false);
  expect(settled).not.toHaveBeenCalled();
  expect(overlapping.preventDefault).toHaveBeenCalledTimes(3);
  expect(overlapping.stopPropagation).toHaveBeenCalledOnce();
  expect(overlapping.dataTransfer.dropEffect).toBe('none');
  expect(upload).toHaveBeenCalledExactlyOnceWith([file]);

  await act(async () => {
    finish();
    await completion;
  });
  expect(settled).toHaveBeenCalledOnce();
  expect(result.current.busy).toBe(false);
  const next = drag(transfer([later]));
  act(() => result.current.onDragOver(next));
  expect(next.dataTransfer.dropEffect).toBe('copy');
  expect(result.current.draggingFiles).toBe(true);
  act(() => { result.current.onDrop(next); });
  expect(upload).toHaveBeenNthCalledWith(2, [later]);
  expect(result.current.busy).toBe(false);
});

it('releases a rejected native drop without treating a host error as a file read error', async () => {
  let fail!: (error: Error) => void;
  const pending = new Promise<void>((_, reject) => { fail = reject; });
  const upload = vi.fn().mockReturnValueOnce(pending);
  const { result, rerender } = renderHook(({ disabled }) => useFileDropTarget(upload, { disabled, mode: 'native-files' }), {
    initialProps: { disabled: false },
  });
  const file = new File([], 'document.txt');
  const failure = new Error('host validation failed');
  let completion: void | Promise<void>;
  act(() => { completion = result.current.onDrop(drag(transfer([file]))); });
  rerender({ disabled: true });
  rerender({ disabled: false });
  expect(result.current.busy).toBe(true);
  act(() => { result.current.onDrop(drag(transfer([file]))); });
  expect(upload).toHaveBeenCalledExactlyOnceWith([file]);

  await act(async () => {
    fail(failure);
    await expect(completion).rejects.toBe(failure);
  });
  expect(result.current.busy).toBe(false);
  expect(result.current.dropReadError).toBeNull();
  act(() => { result.current.onDrop(drag(transfer([file]))); });
  expect(upload).toHaveBeenNthCalledWith(2, [file]);
});

it('releases the native drop lock after a synchronous throw and accepts legacy synchronous callbacks', () => {
  const failure = new Error('host callback threw');
  const upload = vi.fn(() => 42).mockImplementationOnce(() => { throw failure; });
  const { result } = renderHook(() => useFileDropTarget(upload, { mode: 'native-files' }));
  const file = new File([], 'document.txt');
  act(() => {
    expect(() => result.current.onDrop(drag(transfer([file])))).toThrow(failure);
    expect(result.current.onDrop(drag(transfer([file])))).toBeUndefined();
  });
  expect(upload).toHaveBeenCalledTimes(2);
  expect(result.current.busy).toBe(false);
});

it.each(['onDragEnter', 'onDragOver'] as const)('keeps native drag state between nested elements after %s', start => {
  const parent = document.createElement('div');
  const child = parent.appendChild(document.createElement('div'));
  const dataTransfer = transfer();
  const { result } = renderHook(() => useFileDropTarget(vi.fn(), { mode: 'native-files' }));
  act(() => {
    result.current[start](drag(dataTransfer, parent));
    result.current.onDragEnter(drag(dataTransfer, parent));
    result.current.onDragLeave(drag(dataTransfer, parent, child));
  });
  expect(result.current.draggingFiles).toBe(true);
  act(() => result.current.onDragLeave(drag(dataTransfer, parent)));
  expect(result.current.draggingFiles).toBe(false);
});

it.each(['expand-directories', 'native-files'] as const)('consumes a disabled file drop in %s mode', mode => {
  const upload = vi.fn();
  const { result } = renderHook(() => useFileDropTarget(upload, { disabled: true, mode }));
  const dataTransfer = transfer([new File([], 'a.txt')]);
  const event = drag(dataTransfer);
  act(() => {
    result.current.onDragEnter(event);
    result.current.onDragOver(event);
    result.current.onDrop(event);
  });
  expect(event.preventDefault).toHaveBeenCalledTimes(3);
  expect(event.stopPropagation).toHaveBeenCalledOnce();
  expect(dataTransfer.dropEffect).toBe('none');
  expect(result.current.draggingFiles).toBe(false);
  expect(result.current.dropReadError).toBeNull();
  expect(dataTransfer.items[0]!.webkitGetAsEntry).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});

function directoryDrop() {
  const file = new File(['content'], 'leaf.txt');
  let notifyReadStarted!: () => void;
  const readStarted = new Promise<void>(resolve => { notifyReadStarted = resolve; });
  let finish!: () => void;
  const leaf = {
    isFile: true,
    fullPath: '/outer/inner/leaf.txt',
    file: (success: (file: File) => void) => {
      finish = () => success(file);
      notifyReadStarted();
    },
  };
  function directory(entries: unknown[]) {
    const batches = [entries, []];
    return {
      isDirectory: true,
      createReader: () => ({ readEntries: (success: (entries: unknown[]) => void) => success(batches.shift()!) }),
    };
  }
  const dataTransfer = transfer();
  dataTransfer.items[0]!.webkitGetAsEntry.mockReturnValue(directory([directory([leaf])]));
  return { event: drag(dataTransfer), file, readStarted, finish: () => finish() };
}

it('preserves legacy directory recursion', async () => {
  const upload = vi.fn();
  const { result } = renderHook(() => useFileDropTarget(upload));
  const pending = directoryDrop();
  await act(async () => {
    result.current.onDrop(pending.event);
    await pending.readStarted;
  });
  await act(async () => pending.finish());
  expect(upload).toHaveBeenCalledExactlyOnceWith([pending.file]);
  expect(pending.file).toHaveProperty('relativePath', 'outer/inner/leaf.txt');
});

it.each(['disable', 'unmount'])('invalidates an in-flight directory read on %s', async action => {
  const upload = vi.fn();
  const { result, rerender, unmount } = renderHook(({ disabled }) => useFileDropTarget(upload, { disabled }), {
    initialProps: { disabled: false },
  });
  const pending = directoryDrop();
  await act(async () => {
    result.current.onDrop(pending.event);
    await pending.readStarted;
  });
  act(() => result.current.onDragEnter(pending.event));
  if (action === 'disable') {
    rerender({ disabled: true });
    expect(result.current.draggingFiles).toBe(false);
    expect(result.current.dropReadError).toBeNull();
    rerender({ disabled: false });
  } else {
    unmount();
  }
  await act(async () => pending.finish());
  expect(upload).not.toHaveBeenCalled();
});
