// Bypass 1, import() form.
export async function load(): Promise<unknown> {
  const prisma = await import('@prisma/client');
  return prisma;
}
