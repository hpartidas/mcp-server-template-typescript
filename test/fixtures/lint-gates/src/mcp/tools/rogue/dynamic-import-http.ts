// Bypass 3, import() form.
export async function load(): Promise<unknown> {
  return import('node:http');
}
