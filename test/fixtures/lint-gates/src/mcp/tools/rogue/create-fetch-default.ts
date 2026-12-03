// Bypass 2: createFetchWithInit reached through the SDK's default export.
import sdk from '@modelcontextprotocol/server';

export async function probe(): Promise<unknown> {
  return (sdk as unknown as { createFetchWithInit: () => typeof fetch })
    .createFetchWithInit()
    .call(undefined, 'https://example.test');
}
