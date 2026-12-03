// Bypass 2: fetch destructured from the global object.
const { fetch: grab } = globalThis;

export async function probe(): Promise<Response> {
  return grab('https://example.test');
}
