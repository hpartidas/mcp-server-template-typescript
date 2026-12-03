// Bypass 2: createFetchWithInit destructured from an awaited import().
export async function probe(): Promise<Response> {
  const { createFetchWithInit } = await import('@modelcontextprotocol/server');
  return createFetchWithInit()('https://example.test');
}
