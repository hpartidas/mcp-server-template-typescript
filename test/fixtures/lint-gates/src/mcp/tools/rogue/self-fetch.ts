// Bypass 2: fetch as a property of self.
export async function probe(): Promise<Response> {
  return self.fetch('https://example.test');
}
