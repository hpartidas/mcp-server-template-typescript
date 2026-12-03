// Bypass 2: the bare fetch global.
export async function probe(): Promise<Response> {
  return fetch('https://example.test');
}
