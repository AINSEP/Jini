/** Select the owner package while leaving each scan's builtin and peer policy separate. */
export function packageName({ specifier }: { specifier: string }): string {
  return specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
}
