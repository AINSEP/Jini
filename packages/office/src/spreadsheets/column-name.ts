/** The letters of a zero-based column: 0 is A, 26 is AA. */
export function columnName(column: number) {
  let letters = '';
  for (let index = column + 1; index > 0; index = Math.floor((index - 1) / 26)) {
    letters = String.fromCharCode(65 + ((index - 1) % 26)) + letters;
  }
  return letters;
}
