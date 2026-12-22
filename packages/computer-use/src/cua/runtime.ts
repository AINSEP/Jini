/** The pinned Cua Driver release. The host supplies download (which must verify the checksum) and exec. */
import path from 'node:path';

const version = '0.71.1';
const releases: Record<string, readonly [asset: string, sha256: string]> = {
  'darwin-arm64': ['darwin-universal.tar.gz', '9b1e14517427551e21fefc18d716453518098e7dab44d0867ebf18595737dc85'],
  'darwin-x64': ['darwin-universal.tar.gz', '9b1e14517427551e21fefc18d716453518098e7dab44d0867ebf18595737dc85'],
  'win32-arm64': ['windows-arm64-binary.zip', '6c9b544171c09f50ddb4909dd0a138a84dc2d01fec0c103ad14aaf7853e16f23'],
  'win32-x64': ['windows-x86_64-binary.zip', 'e588382f657eb35c76fa036ef13f6d24e47d254772a31b3b7e78c36e9fb6fe26'],
};

export const supported = Object.hasOwn(releases, `${process.platform}-${process.arch}`);
export const driver = (root: string) => process.platform === 'darwin'
  ? path.join(root, 'CuaDriver.app', 'Contents', 'MacOS', 'cua-driver') : path.join(root, 'cua-driver.exe');

export async function install({ root, exec, download }: {
  root: string;
  exec: (command: string, args: string[]) => Promise<unknown>;
  download: (url: string, sha256: string) => Promise<string>;
}) {
  const release = releases[`${process.platform}-${process.arch}`];
  if (!release) throw new Error('Cua Driver has no release for this platform.');
  const [asset, checksum] = release;
  const archive = await download(`https://github.com/trycua/cua/releases/download/cua-driver-rs-v${version}/cua-driver-rs-${version}-${asset}`, checksum);
  await exec('tar', ['-xf', archive, '-C', root, ...(process.platform === 'darwin' ? ['--strip-components=1'] : [])]);
}
