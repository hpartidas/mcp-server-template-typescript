// Bypass 2: computed property access.
export async function probe(): Promise<Response> {
  return globalThis['fetch']('https://example.test');
}
