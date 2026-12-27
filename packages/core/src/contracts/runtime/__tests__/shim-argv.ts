/** What the program behind a `.cmd` shim receives from a planned `cmd.exe /d /s /c` invocation:
 * cmd drops the carets outside quotes, the shim forwards the rest, and the program splits it the way
 * the Microsoft C runtime does. A model of Windows for tests that run elsewhere. */
export function shimArgv(args: readonly string[]): string[] {
  let quoted = false;
  let line = '';
  for (const char of args[3]!.slice(1, -1)) {
    if (char === '"') quoted = !quoted;
    if (char !== '^' || quoted) line += char;
  }
  const argv: string[] = [];
  let index = 0;
  while (index < line.length) {
    let value = '';
    let inside = false;
    while (index < line.length && (inside || line[index] !== ' ')) {
      let slashes = 0;
      while (line[index] === '\\') { slashes += 1; index += 1; }
      if (line[index] !== '"') {
        value += '\\'.repeat(slashes);
        if (index < line.length && (inside || line[index] !== ' ')) value += line[index++];
        continue;
      }
      value += '\\'.repeat(slashes >> 1);
      if (slashes % 2) value += '"';
      else if (inside && line[index + 1] === '"') { value += '"'; index += 1; }
      else inside = !inside;
      index += 1;
    }
    argv.push(value);
    while (line[index] === ' ') index += 1;
  }
  return argv;
}
