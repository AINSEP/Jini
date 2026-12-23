import { mockState, withPlatformAsync } from './process-fixtures.js';
import { describe, expect, it, vi } from 'vitest';
import { readProcessCensus, listProcessSnapshots, listProcessUsage, parseProcessFootprint, sampleProcessPrivateMemory } from '../process.js';
import { DARWIN_FOOTPRINT_SCRIPT } from '../process-darwin-footprint.js';

const POWERSHELL_PATH = /^[A-Za-z]:\\.*\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i;

/** What the macOS script prints: one `pid base64(uint64le)` line per process. */
function footprintLines(rows: ReadonlyArray<readonly [number, number]>): string {
  return rows.map(([pid, bytes]) => {
    const field = Buffer.alloc(8);
    field.writeBigUInt64LE(BigInt(bytes));
    return `${pid} ${field.toString('base64')}`;
  }).join('\n');
}

describe('@jini-ai/platform — process — listProcessSnapshots (POSIX)', () => {
  it('enumerates real running processes via ps, including the current test process', async () => {
    if (process.platform === 'win32') return;
    const snapshots = await listProcessSnapshots();
    expect(snapshots.length).toBeGreaterThan(0);
    expect(snapshots.some((snapshot) => snapshot.pid === process.pid)).toBe(true);
  });

  it('filters out lines that do not match the pid/ppid/command shape', async () => {
    mockState.execFileImpl = (_command, _args, _options, callback) => {
      const stdout = ['  123   1   /bin/real-thing', 'not-a-valid-line', '', '  456   123   another-process --flag'].join(
        '\n',
      );
      callback(null, stdout, '');
    };
    await expect(listProcessSnapshots()).resolves.toEqual([
      { command: '/bin/real-thing', pid: 123, ppid: 1 },
      { command: 'another-process --flag', pid: 456, ppid: 123 },
    ]);
  });

  it('asks ps for the bare executable name instead of the command line when commandLines is false', async () => {
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    mockState.execFileImpl = (command, args, _options, callback) => {
      calls.push({ command, args });
      callback(null, '  321   1   node\n', '');
    };
    await withPlatformAsync('linux', async () => {
      await expect(listProcessSnapshots({}, { commandLines: false })).resolves.toEqual([{ command: 'node', pid: 321, ppid: 1 }]);
    });
    expect(calls).toEqual([{ command: 'ps', args: ['-axo', 'pid=,ppid=,comm='] }]);
  });

  it('returns an empty list when the ps call fails', async () => {
    mockState.execFileImpl = (_command, _args, _options, callback) => callback(new Error('ps not found'), '', '');
    await expect(listProcessSnapshots()).resolves.toEqual([]);
  });
});

describe('@jini-ai/platform — process — listProcessSnapshots (Windows)', () => {
  it('read-only desktop enumeration retains live identities without command lines or usage metrics', async () => {
    const run = vi.fn(async () => ({ code: undefined, error: null, ok: true, stderr: '', stdout: JSON.stringify([
      { ProcessId: 101, ParentProcessId: 1, Name: 'node.exe', CommandLine: 'must-never-be-returned' },
      { ProcessId: 102, ParentProcessId: 101, Name: null },
    ]) }));
    await expect(listProcessSnapshots({ platform: 'win32', run }, { commandLines: false, timeoutMs: 250 })).resolves.toEqual([
      { pid: 101, ppid: 1, command: 'node.exe' }, { pid: 102, ppid: 101, command: '' },
    ]);
    expect(run).toHaveBeenCalledWith(expect.stringMatching(POWERSHELL_PATH), expect.arrayContaining([
      "$ErrorActionPreference = 'Stop'; Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name | ConvertTo-Json -Compress",
    ]), expect.objectContaining({ timeout: 250 }));
  });

  it('wraps a single (non-array) Get-CimInstance JSON object into a one-element list', async () => {
    mockState.execFileImpl = (_command, _args, _options, callback) => {
      callback(null, JSON.stringify({ CommandLine: 'C:\\node.exe app.js', ParentProcessId: 1, ProcessId: 100 }), '');
    };
    await expect(withPlatformAsync('win32', () => listProcessSnapshots())).resolves.toEqual([
      { command: 'C:\\node.exe app.js', pid: 100, ppid: 1 },
    ]);
  });

  it('parses an array of records, filtering out ones with blank/missing CommandLine or a non-numeric id', async () => {
    mockState.execFileImpl = (_command, _args, _options, callback) => {
      const records = [
        { CommandLine: 'C:\\a.exe', ParentProcessId: '1', ProcessId: '200' },
        { CommandLine: '   ', ParentProcessId: 1, ProcessId: 201 },
        { CommandLine: 'C:\\b.exe', ParentProcessId: 1, ProcessId: 'not-a-number' },
        { CommandLine: null, ParentProcessId: 1, ProcessId: 202 },
      ];
      callback(null, JSON.stringify(records), '');
    };
    await expect(withPlatformAsync('win32', () => listProcessSnapshots())).resolves.toEqual([
      { command: 'C:\\a.exe', pid: 200, ppid: 1 },
    ]);
  });

  it('returns an empty list for blank stdout', async () => {
    mockState.execFileImpl = (_command, _args, _options, callback) => callback(null, '   \n', '');
    await expect(withPlatformAsync('win32', () => listProcessSnapshots())).resolves.toEqual([]);
  });

  it('returns an empty list when the powershell call fails', async () => {
    mockState.execFileImpl = (_command, _args, _options, callback) => callback(new Error('powershell missing'), '', '');
    await expect(withPlatformAsync('win32', () => listProcessSnapshots())).resolves.toEqual([]);
  });
});

describe('@jini-ai/platform — process — listProcessUsage', () => {
  it('converts macOS RSS and CPU formats, preserving spaces in executable basenames', async () => {
    mockState.execFileImpl = (command, args, options, callback) => {
      expect(command).toBe('ps');
      expect(args).toEqual(['-axo', 'pid=,ppid=,rss=,time=,comm=']);
      expect(options).toEqual({ encoding: 'utf8', timeout: 5000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
      callback(null, [
        '  123 1 2048 02:03.45 /usr/local/bin/node',
        '  124 123 512 01:02:03 /Applications/Browser.app/Contents/MacOS/Browser Helper',
        '  125 123 0 2-03:04:05 /bin/worker',
      ].join('\n'), '');
    };
    await expect(listProcessUsage({ platform: 'darwin' })).resolves.toEqual([
      { pid: 123, ppid: 1, rssBytes: 2097152, cpuSeconds: 123.45, name: 'node' },
      { pid: 124, ppid: 123, rssBytes: 524288, cpuSeconds: 3723, name: 'Browser Helper' },
      { pid: 125, ppid: 123, rssBytes: 0, cpuSeconds: 183845, name: 'worker' },
    ]);
  });

  it('uses the same ps fields on Linux and ignores malformed rows without losing valid rows', async () => {
    mockState.execFileImpl = (_command, _args, _options, callback) => callback(null, [
      '  42 0 1 00:00:01 /usr/bin/worker',
      'bad row', '  43 1 12 invalid /bin/worker', '  44 1 -1 00:00:01 /bin/worker',
      '  99999999999999999999 1 12 00:00:01 /bin/worker', '',
    ].join('\r\n'), '');
    await expect(listProcessUsage({ platform: 'linux' })).resolves.toEqual([
      { pid: 42, ppid: 0, rssBytes: 1024, cpuSeconds: 1, name: 'worker' },
    ]);
  });

  const cimRecord = {
    ProcessId: 100, ParentProcessId: 1, WorkingSetSize: '1048576',
    UserModeTime: '20000000', KernelModeTime: '15000000', Name: 'C:\\Program Files\\Runtime\\node.exe',
    CommandLine: 'node.exe --token=must-never-be-returned',
  };

  it('converts a single CIM object with byte RSS and 100ns CPU counters, exposing only its basename', async () => {
    mockState.execFileImpl = (command, args, _options, callback) => {
      // Resolved under System32 rather than through the cwd-first Windows command search.
      expect(command).toMatch(POWERSHELL_PATH);
      expect(args).toEqual(['-NoProfile', '-NonInteractive', '-Command',
        "$ErrorActionPreference = 'Stop'; Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, WorkingSetSize, UserModeTime, KernelModeTime, Name | ConvertTo-Json -Compress"]);
      callback(null, JSON.stringify(cimRecord), '');
    };
    await expect(listProcessUsage({ platform: 'win32' })).resolves.toEqual([
      { pid: 100, ppid: 1, rssBytes: 1048576, cpuSeconds: 3.5, name: 'node.exe' },
    ]);
  });

  it('handles CIM arrays, numeric counters and null names without falling back to command lines', async () => {
    mockState.execFileImpl = (_command, _args, _options, callback) => callback(null, JSON.stringify([
      cimRecord,
      { ...cimRecord, ProcessId: '101', WorkingSetSize: 0, UserModeTime: 0, KernelModeTime: 0, Name: null },
    ]), '');
    await expect(listProcessUsage({ platform: 'win32' })).resolves.toEqual([
      { pid: 100, ppid: 1, rssBytes: 1048576, cpuSeconds: 3.5, name: 'node.exe' },
      { pid: 101, ppid: 1, rssBytes: 0, cpuSeconds: 0, name: '' },
    ]);
  });

  it('drops incomplete or invalid CIM metrics while retaining valid records', async () => {
    mockState.execFileImpl = (_command, _args, _options, callback) => callback(null, JSON.stringify([
      null, {}, { ...cimRecord, ProcessId: 'bad' }, { ...cimRecord, ParentProcessId: null },
      { ...cimRecord, WorkingSetSize: null }, { ...cimRecord, WorkingSetSize: -1 },
      { ...cimRecord, UserModeTime: '' }, { ...cimRecord, KernelModeTime: 'Infinity' }, cimRecord,
    ]), '');
    await expect(listProcessUsage({ platform: 'win32' })).resolves.toEqual([
      { pid: 100, ppid: 1, rssBytes: 1048576, cpuSeconds: 3.5, name: 'node.exe' },
    ]);
  });

  it.each(['', '   \n', 'null', '[]', '{broken'])('returns [] for absent or malformed CIM output %j', async (stdout) => {
    mockState.execFileImpl = (_command, _args, _options, callback) => callback(null, stdout, '');
    await expect(listProcessUsage({ platform: 'win32' })).resolves.toEqual([]);
  });

  it.each(['darwin', 'win32'] as const)('returns [] on %s execution failure, even with partial output', async (platform) => {
    mockState.execFileImpl = (_command, _args, _options, callback) => {
      callback(new Error('timeout or output limit'), '42 1 1024 00:01 /bin/worker', '');
    };
    await expect(listProcessUsage({ platform })).resolves.toEqual([]);
  });

  it('accepts an injected execution port and timeout override', async () => {
    const run = vi.fn(async () => ({
      code: undefined, error: null, ok: true, stderr: '', stdout: '42 1 1 00:01 /bin/worker',
    }));
    await expect(listProcessUsage({ platform: 'linux', run }, { timeoutMs: 250 })).resolves.toEqual([
      { pid: 42, ppid: 1, rssBytes: 1024, cpuSeconds: 1, name: 'worker' },
    ]);
    expect(run).toHaveBeenCalledWith('ps', ['-axo', 'pid=,ppid=,rss=,time=,comm='], {
      encoding: 'utf8', timeout: 250, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
    });
  });

  it('returns [] when the injected execution port rejects', async () => {
    const run = vi.fn(async () => { throw new Error('unavailable'); });
    await expect(listProcessUsage({ run })).resolves.toEqual([]);
  });

  it('defaults to the host platform when no ports are supplied', async () => {
    mockState.execFileImpl = (command, _args, _options, callback) => {
      if (process.platform === 'win32') expect(command).toMatch(POWERSHELL_PATH);
      else expect(command).toBe('ps');
      callback(null, '', '');
    };
    await expect(listProcessUsage()).resolves.toEqual([]);
  });
});

describe('@jini-ai/platform — process — sampleProcessPrivateMemory', () => {
  it.each([['12 B', 12], ['2 KB', 2048], ['1.5 MB', 1572864], ['1 GB', 1073741824]] as const)(
    'preserves the existing footprint parser units: %s', (reading, bytes) => {
      expect(parseProcessFootprint({ text: `Footprint: ${reading}` })).toBe(bytes);
    },
  );

  it.each(['unreadable', 'Footprint: ... MB'])('invalid footprint output stays null: %s', (text) => {
    expect(parseProcessFootprint({ text })).toBeNull();
  });

  it('defaults to the host platform and real executor, reporting every unique PID as unavailable off macOS/Windows without probing', async () => {
    const calls: string[] = [];
    mockState.execFileImpl = (command, _args, _options, callback) => { calls.push(command); callback(null, '', ''); };
    await expect(withPlatformAsync('linux', () => sampleProcessPrivateMemory({ pids: [7, 8, 7] }))).resolves.toEqual({
      metric: 'unavailable', readings: [{ pid: 7, bytes: null }, { pid: 8, bytes: null }],
    });
    expect(calls).toEqual([]);
  });

  it('defaults to the real executor when only the platform is injected', async () => {
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    mockState.execFileImpl = (command, args, _options, callback) => { calls.push({ command, args }); callback(null, footprintLines([[9, 2048]]), ''); };
    await expect(sampleProcessPrivateMemory({ pids: [9], platform: 'darwin' })).resolves.toEqual({
      metric: 'physical-footprint', readings: [{ pid: 9, bytes: 2048 }],
    });
    expect(calls).toEqual([{ command: '/usr/bin/osascript', args: ['-l', 'JavaScript', '-e', DARWIN_FOOTPRINT_SCRIPT, '9'] }]);
  });

  it('Windows private working set joins on PID rather than instance name', async () => {
    const run = vi.fn(async () => ({ code: undefined, error: null, ok: true, stderr: '', stdout: JSON.stringify([
      { IDProcess: 102, Name: 'node', WorkingSetPrivate: '4096', WorkingSet: 999999, PrivateBytes: 888888 },
      { IDProcess: 101, Name: 'node#1', WorkingSetPrivate: '2048', WorkingSet: 999999, PrivateBytes: 888888 },
      { IDProcess: 0, Name: '_Total', WorkingSetPrivate: 777777 },
    ]) }));
    await expect(sampleProcessPrivateMemory({ pids: [101, 102, 101, 103], platform: 'win32', run }, { timeoutMs: 250 })).resolves.toEqual({
      metric: 'private-working-set', readings: [{ pid: 101, bytes: 2048 }, { pid: 102, bytes: 4096 }, { pid: 103, bytes: null }],
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(expect.stringMatching(POWERSHELL_PATH), ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference = 'Stop'; Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Select-Object IDProcess, WorkingSetPrivate | ConvertTo-Json -Compress"], {
      encoding: 'utf8', timeout: 250, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
    });
  });

  it('macOS reads every unique PID in one bounded call and keeps unreadable results null', async () => {
    const run = vi.fn(async () => ({
      code: undefined, error: null, ok: true, stderr: '', stdout: `${footprintLines([[101, 1572864], [99, 7]])}\n102 -\n103 junk\n`,
    }));
    await expect(sampleProcessPrivateMemory({ pids: [101, 102, 103, 101], platform: 'darwin', run })).resolves.toEqual({
      metric: 'physical-footprint', readings: [{ pid: 101, bytes: 1572864 }, { pid: 102, bytes: null }, { pid: 103, bytes: null }],
    });
    expect(run).toHaveBeenCalledExactlyOnceWith('/usr/bin/osascript', ['-l', 'JavaScript', '-e', DARWIN_FOOTPRINT_SCRIPT, '101', '102', '103'], {
      encoding: 'utf8', timeout: 5000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
    });
  });

  it('macOS output that names a PID twice leaves that PID unknown', async () => {
    const run = vi.fn(async () => ({ code: undefined, error: null, ok: true, stderr: '', stdout: footprintLines([[101, 1], [102, 2], [101, 3]]) }));
    await expect(sampleProcessPrivateMemory({ pids: [101, 102], platform: 'darwin', run })).resolves.toEqual({
      metric: 'physical-footprint', readings: [{ pid: 101, bytes: null }, { pid: 102, bytes: 2 }],
    });
  });

  it.each(['null', '{broken', '{}', '[{"IDProcess":101,"WorkingSetPrivate":null}]', '[{"IDProcess":101,"WorkingSetPrivate":-1}]'])('missing Windows counters stay unavailable: %s', async (stdout) => {
    const run = vi.fn(async () => ({ code: undefined, error: null, ok: true, stderr: '', stdout }));
    await expect(sampleProcessPrivateMemory({ pids: [101], platform: 'win32', run })).resolves.toEqual({
      metric: 'private-working-set', readings: [{ pid: 101, bytes: null }],
    });
  });

  it.each(['darwin', 'win32'] as const)('failed or rejected %s probes never use partial output', async (platform) => {
    const run = vi.fn(async () => ({ code: 1, error: new Error('timeout'), ok: false, stderr: '', stdout: footprintLines([[101, 1048576]]) }));
    const expected = { metric: platform === 'darwin' ? 'physical-footprint' : 'private-working-set', readings: [{ pid: 101, bytes: null }] };
    await expect(sampleProcessPrivateMemory({ pids: [101], platform, run })).resolves.toEqual(expected);
    run.mockImplementation(async () => { throw new Error('unavailable'); });
    await expect(sampleProcessPrivateMemory({ pids: [101], platform, run })).resolves.toEqual(expected);
  });

  it('unsupported hosts report unavailable without executing commands', async () => {
    const run = vi.fn();
    await expect(sampleProcessPrivateMemory({ pids: [101], platform: 'linux', run })).resolves.toEqual({
      metric: 'unavailable', readings: [{ pid: 101, bytes: null }],
    });
    expect(run).not.toHaveBeenCalled();
  });

  it('rejects invalid PIDs and oversized samples before executing probes', async () => {
    const run = vi.fn();
    await expect(sampleProcessPrivateMemory({ pids: [0], run })).rejects.toThrow(/PID/);
    await expect(sampleProcessPrivateMemory({ pids: [1, 2], run }, { maxPids: 1 })).rejects.toThrow(/limit/);
    await expect(sampleProcessPrivateMemory({ pids: [], platform: 'darwin', run })).resolves.toEqual({ metric: 'physical-footprint', readings: [] });
    expect(run).not.toHaveBeenCalled();
  });
});


it('enumeration treats a malformed PowerShell response as unavailable even when the command exits successfully', async () => {
  const run = vi.fn(async () => ({ code: 0, error: null, ok: true, stderr: '', stdout: '[{"ProcessId":101,' }));
  await expect(listProcessSnapshots({ platform: 'win32', run }, { commandLines: false, timeoutMs: 400 })).resolves.toEqual([]);
  expect(run).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(POWERSHELL_PATH), [
    '-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference = 'Stop'; Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name | ConvertTo-Json -Compress",
  ], { encoding: 'utf8', timeout: 400, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
});

it('rejects invalid Windows sample limits before a probe and keeps a valid bounded PID sample', async () => {
  const run = vi.fn(async () => ({ code: 0, error: null, ok: true, stderr: '',
    stdout: '[{"IDProcess":0,"WorkingSetPrivate":23},{"IDProcess":"89","WorkingSetPrivate":"2048"}]' }));
  for (const maxPids of [0, -1, 0.5, Number.NaN]) {
    await expect(sampleProcessPrivateMemory({ pids: [], platform: 'win32', run }, { maxPids })).rejects.toThrow(new RangeError('process sample exceeds PID limit'));
  }
  expect(run.mock.calls).toEqual([]);
  await expect(sampleProcessPrivateMemory({ pids: [89], platform: 'win32', run }, { maxPids: 1 })).resolves.toEqual({
    metric: 'private-working-set', readings: [{ pid: 89, bytes: 2048 }],
  });
});

describe('readProcessCensus', () => {
  it('distinguishes a failed process probe from a successful empty census', async () => {
    const failed = async () => ({ ok: false, code: 1, error: new Error('ps failed'), stderr: 'unavailable', stdout: '' });
    const empty = async () => ({ ok: true, code: undefined, error: null, stderr: '', stdout: '' });
    await expect(readProcessCensus({ platform: 'linux', run: failed })).resolves.toEqual({ ok: false, reason: 'probe-failed' });
    await expect(readProcessCensus({ platform: 'linux', run: empty })).resolves.toEqual({ ok: true, snapshots: [] });
    await expect(listProcessSnapshots({ platform: 'linux', run: failed })).resolves.toEqual([]);
  });

  it('reports an invalid Windows census without exposing the command output', async () => {
    const run = async () => ({ ok: true, code: undefined, error: null, stderr: '', stdout: 'invalid JSON' });
    await expect(readProcessCensus({ platform: 'win32', run })).resolves.toEqual({ ok: false, reason: 'invalid-output' });
  });
});
