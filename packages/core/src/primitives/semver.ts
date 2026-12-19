// semver §11 precedence: a normal release outranks a prerelease of the same
// core version; otherwise compare dot-separated identifiers left to right —
// numeric ones numerically and ranked below alphanumeric, and a longer set of
// identifiers wins when all preceding ones are equal.
export function comparePrerelease(left: string | null, right: string | null): number {
  // A missing prerelease (a normal release) ranks above any prerelease.
  if (left === null || right === null) return Number(left === null) - Number(right === null);
  const a = left.split('.');
  const b = right.split('.');
  const shared = Math.min(a.length, b.length);
  for (let i = 0; i < shared; i += 1) {
    const order = compareIdentifier(a[i]!, b[i]!);
    if (order !== 0) return order;
  }
  return Math.sign(a.length - b.length);
}

function compareIdentifier(x: string, y: string): number {
  const xNum = /^\d+$/.test(x);
  const yNum = /^\d+$/.test(y);
  if (xNum && yNum) {
    // Compare decimal digits directly so long identifiers never lose precision.
    const left = x.replace(/^0+(?=\d)/, '');
    const right = y.replace(/^0+(?=\d)/, '');
    return Math.sign(left.length - right.length) || compareIdentifierText(left, right);
  }
  if (xNum !== yNum) return xNum ? -1 : 1;
  return compareIdentifierText(x, y);
}

function compareIdentifierText(x: string, y: string): number {
  if (x === y) return 0;
  return x < y ? -1 : 1;
}
