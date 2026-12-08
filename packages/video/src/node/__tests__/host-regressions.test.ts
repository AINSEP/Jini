import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { findVideoBinaries } from '../binaries.js';
import { runLowPriorityVideoProcess } from '../process.js';

test.skipIf(process.platform === 'win32')('uses host paths, then environment paths, then PATH, independently for both binaries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'video-resolution-'));
  const tools = async (directory: string) => {
    await mkdir(directory);
    const ffmpeg = join(directory, 'ffmpeg');
    const ffprobe = join(directory, 'ffprobe');
    for (const path of [ffmpeg, ffprobe]) await writeFile(path, '', { mode: 0o700 });
    return { ffmpeg, ffprobe };
  };
  try {
    const host = await tools(join(root, 'host'));
    const configured = await tools(join(root, 'env'));
    const path = await tools(join(root, 'path'));
    const env = { FFMPEG_PATH: configured.ffmpeg, FFPROBE_PATH: configured.ffprobe, PATH: join(root, 'path') };
    const options = { ffmpegPath: host.ffmpeg, ffprobePath: host.ffprobe, env };
    expect(await findVideoBinaries({}, options)).toEqual(host);
    expect(await findVideoBinaries({}, { env })).toEqual(configured);
    expect(await findVideoBinaries({}, { env: { PATH: env.PATH } })).toEqual(path);
    const mixedOptions = { ffmpegPath: host.ffmpeg, env: { PATH: env.PATH, FFPROBE_PATH: configured.ffprobe } };
    expect(await findVideoBinaries({}, mixedOptions)).toEqual({ ffmpeg: host.ffmpeg, ffprobe: configured.ffprobe });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test.skipIf(process.platform !== 'win32').each(['canceled', 'timeout'] as const)('stops a real Windows ffmpeg on %s without trying a POSIX process group', async reason => {
  const controller = new AbortController();
  let running: ChildProcess | undefined;
  let sawProgress = false;
  const killGroup = vi.fn(({ pid }: { pid: number }) => process.kill(-pid, 'SIGKILL'));
  const spawnProcess = ((...args: Parameters<typeof spawn>) => running = spawn(...args)) as typeof spawn;
  const pending = runLowPriorityVideoProcess({
    command: process.env['VIDEO_TEST_FFMPEG'] ?? 'ffmpeg', spawnProcess, killGroup,
    args: ['-hide_banner', '-loglevel', 'error', '-nostdin', '-re', '-f', 'lavfi', '-i', 'color=size=16x16:rate=10', '-progress', 'pipe:1', '-f', 'null', '-'],
  }, {
    timeoutMs: 4_000, maxOutputBytes: 1_024, signal: controller.signal,
    onStdoutChunk: () => { sawProgress = true; if (reason === 'canceled') controller.abort(); },
  });
  try {
    await expect(pending).rejects.toMatchObject({ reason });
    expect(sawProgress).toBe(true);
    expect(running?.pid).toBeTypeOf('number');
    expect(() => process.kill(running!.pid!, 0)).toThrow();
    expect(killGroup).not.toHaveBeenCalled();
  } finally { if (running?.exitCode === null && running.signalCode === null) running.kill('SIGKILL'); }
}, 10_000);
