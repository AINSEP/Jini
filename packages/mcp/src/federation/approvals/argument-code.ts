/** Which argument values an approval card may fold. Everything else is text a person reads before approving. */

/** Past this many characters a value is data to scroll through, whatever it says. */
export const VERY_LARGE_LENGTH = 10_000;

const CODE_NAMES = /(?:^|[^a-z])(?:scripts?|code|command|sql|query|stylesheet|css|javascript)(?:[^a-z]|$)/;
const CODE_STARTS = /^\s*(?:#!\/|<(?:!doctype\b|!--|[a-z][a-z0-9-]*(?:\s|\/?>))|(?:SELECT\s[\s\S]+?\sFROM|INSERT\s+INTO|UPDATE\s+\S+\s+SET|DELETE\s+FROM|(?:CREATE|ALTER|DROP)\s+(?:TABLE|INDEX|VIEW))\s)/;

function isJson(value: string): boolean {
  if (!/^\s*[[{]/.test(value)) return false;
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

/** Source code ends most of its lines in a brace or semicolon; prose does not. */
function hasCodeLines(value: string): boolean {
  const lines = value.split("\n").map(line => line.trim()).filter(Boolean);
  return lines.length > 1 && lines.filter(line => /[;{}]$/.test(line)).length * 2 >= lines.length;
}

/** A short single line is readable as it stands, even when it is code.
 * @complexity O(n) in the value length. */
export function isFoldableText({ name, value }: { name: string; value: string }): boolean {
  if (value.length > VERY_LARGE_LENGTH) return true;
  if (value.length <= 60 && !value.includes("\n")) return false;
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  return CODE_NAMES.test(words) || CODE_STARTS.test(value) || isJson(value) || hasCodeLines(value);
}
