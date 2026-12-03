// Bypass 6, in a file allowed to import PrismaService: an aliased import,
// then a re-export of the alias.
import { PrismaService as Db } from '@/prisma/prisma.service';

export { Db };
