// A .tsx file is linted and scanned like a .ts file.
export async function probe(): Promise<Response> {
  return fetch('https://example.test');
}
