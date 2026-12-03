// Bypass 2: the global object through an alias.
export async function probe(): Promise<Response> {
  const g = globalThis;
  return g.fetch('https://example.test');
}
