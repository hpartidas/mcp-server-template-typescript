// Bypass 3: createRemoteJWKSet destructured from an awaited import().
export async function probe(): Promise<unknown> {
  const { createRemoteJWKSet } = await import('jose');
  return createRemoteJWKSet(new URL('https://example.test/jwks'));
}
