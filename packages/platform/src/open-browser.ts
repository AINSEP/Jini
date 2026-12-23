import { spawn, type ChildProcess } from 'node:child_process';
import { windowsSystemTool } from './windows-system-tools.js';

export type OpenBrowserResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'invalid-url' | 'unsupported-platform' | 'launch-failed' | 'unconfirmed'; readonly exitCode?: number };

function browserCommand(platform: NodeJS.Platform, url: string): [string, string[]] | undefined {
  switch (platform) {
    case 'darwin': return ['/usr/bin/open', [url]];
    case 'win32': return [windowsSystemTool({ relativePath: ['rundll32.exe'] }), ['url.dll,FileProtocolHandler', url]];
    case 'linux': return ['xdg-open', [url]];
    default: return undefined;
  }
}

function launcherResult(child: ChildProcess): Promise<OpenBrowserResult> {
  return new Promise(resolve => {
    // An opener may wait for the browser to exit. Leave it alone and bound how long callers wait
    // for confirmation. The opener is unreferenced; the bounded timer stays referenced so a CLI
    // awaiting this call cannot exit before it has a result.
    const timer = setTimeout(() => resolve({ ok: false, reason: 'unconfirmed' }), 5_000);
    const finish = (result: OpenBrowserResult) => {
      clearTimeout(timer);
      resolve(result);
    };
    child.once('error', () => finish({ ok: false, reason: 'launch-failed' }));
    child.once('exit', code => finish(code === 0 ? { ok: true } : {
      ok: false, reason: 'launch-failed', ...(code === null ? {} : { exitCode: code }),
    }));
    child.unref();
  });
}

/** Ask the desktop's registered browser to open an HTTP(S) URL. Success confirms the launcher
 * exited successfully. The browser owns navigation and any errors displaying the page. */
export async function openBrowser({ url }: { url: string }, { platform = process.platform }: {
  platform?: NodeJS.Platform;
} = {}): Promise<OpenBrowserResult> {
  const parsed = URL.parse(url);
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    return { ok: false, reason: 'invalid-url' };
  }
  const command = browserCommand(platform, parsed.href);
  if (!command) return { ok: false, reason: 'unsupported-platform' };
  try {
    return await launcherResult(spawn(command[0], command[1], {
      shell: false, stdio: 'ignore', detached: true, windowsHide: true,
    }));
  } catch {
    return { ok: false, reason: 'launch-failed' };
  }
}
