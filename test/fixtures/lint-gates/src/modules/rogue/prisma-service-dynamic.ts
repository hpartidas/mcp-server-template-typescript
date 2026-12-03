// Bypass 6, import() form.
export async function load(): Promise<unknown> {
  return import('@/prisma/prisma.service');
}
