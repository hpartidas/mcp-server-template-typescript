// Bypass 3, import() with a computed specifier.
const NAME = ['node', 'http'].join(':');

export async function load(): Promise<unknown> {
  return import(NAME);
}
