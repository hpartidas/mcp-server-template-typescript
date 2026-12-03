// Bypass 6: the src/prisma/ index by import().
export async function load(): Promise<unknown> {
  return import('../../prisma');
}
