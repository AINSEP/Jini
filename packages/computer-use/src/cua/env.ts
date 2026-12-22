const keys = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'SYSTEMROOT', 'WINDIR',
  'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'TMPDIR', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMDATA']);

/** The only environment the driver process receives, so host secrets never reach it. */
export function driverEnv(env: NodeJS.ProcessEnv, driverPath?: string): NodeJS.ProcessEnv {
  return { ...Object.fromEntries(Object.entries(env).filter(([key]) => keys.has(key.toUpperCase()) && key.toUpperCase() !== 'PATH')),
    PATH: driverPath ?? Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] };
}
