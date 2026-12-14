// Escapes LIKE wildcards so user input matches literally
export default function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}
