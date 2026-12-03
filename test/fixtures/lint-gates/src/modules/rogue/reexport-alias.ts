// Bypass 6: PrismaService imported under an alias, then re-exported.
import { PrismaService as Db } from '@/prisma/prisma.service';

export { Db };
