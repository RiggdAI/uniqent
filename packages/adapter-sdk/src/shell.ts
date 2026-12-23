/** `value` as one single-quoted POSIX shell word, so bundle text is inert in a pasted command. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
