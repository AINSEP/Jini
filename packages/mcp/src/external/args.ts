/** Format stored arguments for the editable field read by parseArgs.
 * Preserve its existing quoting: only empty or whitespace-bearing arguments get quotes.
 * @complexity O(n) in the total argument length.
 */
export function joinArgs({ args }: { args: readonly string[] }): string {
  return args.map((arg) => (arg === "" || /\s/.test(arg) ? `"${arg}"` : arg)).join(" ");
}
