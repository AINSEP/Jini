/** Host-owned signing inputs for electron-builder 26.18 or later. */
export interface DesktopInstallerOptions {
  appId: string;
  productName: string;
  mac?: { identity: string; notarize?: boolean };
  win?: { certificateFile: string; certificatePassword?: string };
}

/**
 * Supply config to electron-builder and show messages in the host's build log.
 * Keep the config private because it can contain the host's certificate password.
 */
export function desktopInstallerSettings({ appId, productName, mac, win }: DesktopInstallerOptions) {
  const messages: string[] = [];
  const identity = mac?.identity.trim() || null;
  const certificateFile = win?.certificateFile.trim();
  if (!identity) messages.push('macOS installer is unsigned. Supply mac.identity to sign it.');
  if (!certificateFile) messages.push('Windows installer is unsigned. Supply win.certificateFile to sign it.');
  return {
    messages,
    config: {
      appId, productName,
      mac: {
        target: ['dmg', 'zip'],
        identity,
        forceCodeSigning: !!identity,
        notarize: !!identity && mac?.notarize === true,
      },
      win: {
        target: ['nsis'],
        signExecutable: !!certificateFile,
        forceCodeSigning: !!certificateFile,
        ...(certificateFile && { signtoolOptions: { ...win, certificateFile } }),
      },
      nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true },
    },
  };
}
