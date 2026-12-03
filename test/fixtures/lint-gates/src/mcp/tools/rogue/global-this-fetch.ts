// Bypass 2: fetch as a property of globalThis.
export async function probe(): Promise<Response> {
  return globalThis.fetch('https://example.test');
}
