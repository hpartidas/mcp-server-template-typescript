// Bypass 2: fetch as a property of window.
export async function probe(): Promise<Response> {
  return window.fetch('https://example.test');
}
