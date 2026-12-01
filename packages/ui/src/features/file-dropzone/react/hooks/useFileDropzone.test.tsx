// @vitest-environment jsdom
import { useRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFileDropzone, type UseFileDropzoneParams } from './useFileDropzone.js';

function file(name = 'a.txt', size = 10): File {
  return new File([new Uint8Array(size)], name);
}

function Harness(props: Partial<UseFileDropzoneParams> & { onFiles: (files: File[]) => void }) {
  const dropzone = useFileDropzone(props);
  const openPickerCalls = useRef(0);
  return (
    <div>
      <div
        data-testid="zone"
        onDragEnter={dropzone.onZoneDragEnter}
        onDragOver={dropzone.onZoneDragOver}
        onDragLeave={dropzone.onZoneDragLeave}
        onDrop={dropzone.onZoneDrop}
      >
        drop here
      </div>
      <input
        type="file"
        data-testid="input"
        ref={dropzone.inputRef}
        onChange={dropzone.onInputChange}
        onClick={dropzone.onInputClick}
      />
      <textarea data-testid="textarea" />
      <span data-testid="dragOver">{String(dropzone.dragOver)}</span>
      <span data-testid="dropReadError">{dropzone.dropReadError ?? ''}</span>
      <button
        type="button"
        data-testid="openPicker"
        onClick={() => {
          openPickerCalls.current += 1;
          dropzone.openPicker();
        }}
      />
    </div>
  );
}

function dataTransfer(files: File[]): DataTransfer {
  return { items: [], files } as unknown as DataTransfer;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useFileDropzone', () => {
  it('openPicker clicks the underlying file input', () => {
    const onFiles = vi.fn();
    render(<Harness onFiles={onFiles} />);
    const input = screen.getByTestId('input') as HTMLInputElement;
    const clickSpy = vi.spyOn(input, 'click');
    fireEvent.click(screen.getByTestId('openPicker'));
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('stages a small selection synchronously on input change and clears any prior error', () => {
    const onFiles = vi.fn();
    const onError = vi.fn();
    render(<Harness onFiles={onFiles} onError={onError} />);
    const input = screen.getByTestId('input') as HTMLInputElement;
    const f = file();
    Object.defineProperty(input, 'files', { value: [f], configurable: true });
    fireEvent.change(input);
    expect(onFiles).toHaveBeenCalledWith([f]);
    expect(onError).toHaveBeenCalledWith(null);
    expect(input.value).toBe('');
  });

  it('an input change with a null `files` (defensive fallback) stages nothing', () => {
    const onFiles = vi.fn();
    render(<Harness onFiles={onFiles} />);
    const input = screen.getByTestId('input') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: null, configurable: true });
    fireEvent.change(input);
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('a zero-file input change stages nothing', () => {
    const onFiles = vi.fn();
    render(<Harness onFiles={onFiles} />);
    const input = screen.getByTestId('input') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [], configurable: true });
    fireEvent.change(input);
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('onInputClick fires onZoneClick', () => {
    const onZoneClick = vi.fn();
    render(<Harness onFiles={vi.fn()} onZoneClick={onZoneClick} />);
    fireEvent.click(screen.getByTestId('input'));
    expect(onZoneClick).toHaveBeenCalledTimes(1);
  });

  it('a large selection stages synchronously', () => {
    const onFiles = vi.fn();
    render(<Harness onFiles={onFiles} />);
    const input = screen.getByTestId('input') as HTMLInputElement;
    const bigSelection = Array.from({ length: 24 }, (_, i) => file(`f${i}.bin`));
    Object.defineProperty(input, 'files', { value: bigSelection, configurable: true });
    fireEvent.change(input);
    expect(onFiles).toHaveBeenCalledWith(bigSelection);
  });

  it('a native drop stages the dropped files', async () => {
    const onFiles = vi.fn();
    render(<Harness onFiles={onFiles} />);
    const zone = screen.getByTestId('zone');
    const f = file('dropped.txt');
    await act(async () => {
      fireEvent.drop(zone, { dataTransfer: dataTransfer([f]) });
      await vi.runAllTimersAsync();
    });
    expect(onFiles).toHaveBeenCalledWith([f]);
  });

  it('drag enter/leave toggles the exposed dragOver state', () => {
    render(<Harness onFiles={vi.fn()} />);
    const zone = screen.getByTestId('zone');
    expect(screen.getByTestId('dragOver').textContent).toBe('false');
    fireEvent.dragEnter(zone, { dataTransfer: dataTransfer([]) });
    expect(screen.getByTestId('dragOver').textContent).toBe('true');
    fireEvent.dragLeave(zone, { dataTransfer: dataTransfer([]) });
    expect(screen.getByTestId('dragOver').textContent).toBe('false');
  });

  it('a drop-read error is exposed via dropReadError and mirrored into onError', async () => {
    const onError = vi.fn();
    render(<Harness onFiles={vi.fn()} onError={onError} />);
    const zone = screen.getByTestId('zone');
    const failingEntry = {
      isFile: false,
      isDirectory: true,
      createReader: () => ({
        readEntries: (_ok: unknown, err: (e: DOMException) => void) => err(new DOMException('boom')),
      }),
    };
    const item = { kind: 'file', webkitGetAsEntry: () => failingEntry };
    await act(async () => {
      fireEvent.drop(zone, { dataTransfer: { items: [item], files: [] } as unknown as DataTransfer });
      await vi.runAllTimersAsync();
    });
    expect(screen.getByTestId('dropReadError').textContent).toMatch(/Could not read/);
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/Could not read/));
  });

  it('paste is ignored entirely by default (enablePaste not set)', () => {
    const onFiles = vi.fn();
    render(<Harness onFiles={onFiles} />);
    const pasted = file('pasted.png');
    const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', { value: { files: [pasted], items: [] } });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('a page-wide paste stages pasted files directly when enablePaste is true', () => {
    const onFiles = vi.fn();
    const onError = vi.fn();
    render(<Harness onFiles={onFiles} onError={onError} enablePaste />);
    const pasted = file('pasted.png');
    const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', { value: { files: [pasted], items: [] } });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(onFiles).toHaveBeenCalledWith([pasted]);
    expect(onError).toHaveBeenCalledWith(null);
  });

  it('a paste with zero files is ignored', () => {
    const onFiles = vi.fn();
    render(<Harness onFiles={onFiles} enablePaste />);
    const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', { value: { files: [], items: [] } });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('a paste landing on a text-entry target is ignored even with enablePaste true', () => {
    const onFiles = vi.fn();
    render(<Harness onFiles={onFiles} enablePaste />);
    const textarea = screen.getByTestId('textarea');
    const pasted = file('pasted.png');
    const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', { value: { files: [pasted], items: [] } });
    Object.defineProperty(event, 'target', { value: textarea });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('removes the paste listener on unmount', () => {
    const onFiles = vi.fn();
    const { unmount } = render(<Harness onFiles={onFiles} enablePaste />);
    unmount();
    const pasted = file('pasted.png');
    const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', { value: { files: [pasted], items: [] } });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(onFiles).not.toHaveBeenCalled();
  });
});
