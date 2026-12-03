// Bypass 3: createRemoteJWKSet reached through import() and a member read.
export async function probe(): Promise<unknown> {
  return (await import('jose')).createRemoteJWKSet(
    new URL('https://example.test/jwks')
  );
}
