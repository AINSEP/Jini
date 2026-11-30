/** Both proofs must complete in the disposable host before packing is reported as successful. */
export function requirePackedHostWitnesses({ output }: { output: string }): void {
  const lines = new Set(output.split(/\r?\n/));
  for (const marker of ['MINIMAL_HOST_TOOL_BOUNDARY_OK', 'MINIMAL_HOST_BOOT_OK']) {
    if (!lines.has(marker)) throw new Error(`health-boot: entry point did not report ${marker}`);
  }
}
