type Target = {
  platform: 'win32' | 'linux' | 'darwin';
  arch: 'x64' | 'arm64';
  libc?: 'glibc' | 'musl';
};

function packageName({ platform, arch, libc }: Target): string {
  const system = platform === 'win32' ? 'windows' : platform;
  const baseline = arch === 'x64' ? '-baseline' : '';
  const abi = platform === 'linux' && libc === 'musl' ? '-musl' : '';
  return `opencode-${system}-${arch}${baseline}${abi}`;
}

const variant = /(?:^|\/)node_modules\/(opencode-(?:windows|darwin|linux)-(?:arm64|x64)(?:-baseline)?(?:-musl)?)\/(.*)$/;
const postinstallCopy = /(?:^|\/)node_modules\/opencode-ai\/bin\/opencode(?:\.exe)?$/;

/**
 * Filter the app packer's file manifest before archiving one target. Keep the
 * selected package metadata for bundledOpenCode resolution. The CLI's postinstall
 * copy reflects the build machine and can differ from the requested target.
 * Pass files from the staged dependency tree, including unpacked native files.
 * @throws If the selected executable is missing or appears in multiple locations.
 */
export function selectOpenCodeFiles({ files, target }: { files: readonly string[]; target: Target }): string[] {
  const name = packageName(target);
  const binary = target.platform === 'win32' ? 'bin/opencode.exe' : 'bin/opencode';
  let count = 0;
  const selected = files.filter(file => {
    const path = file.replaceAll('\\', '/');
    if (postinstallCopy.test(path)) return false;
    const match = variant.exec(path);
    if (!match) return true;
    if (match[1] !== name) return false;
    if (match[2] === binary) count++;
    return true;
  });
  if (count !== 1) throw new Error(`Expected one ${name}/${binary} in the app, found ${count}.`);
  return selected;
}
