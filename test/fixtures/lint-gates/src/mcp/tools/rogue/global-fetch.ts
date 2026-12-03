// Bypass 2: fetch as a property of global.
export async function probe(): Promise<Response> {
  return global.fetch('https://example.test');
}
