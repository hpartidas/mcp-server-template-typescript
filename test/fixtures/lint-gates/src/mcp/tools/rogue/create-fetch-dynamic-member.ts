// Bypass 2: createFetchWithInit reached through import() and a member read.
export async function probe(): Promise<Response> {
  return (await import('@modelcontextprotocol/server')).createFetchWithInit()(
    'https://example.test'
  );
}
