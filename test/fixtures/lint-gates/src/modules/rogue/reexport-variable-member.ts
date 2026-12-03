// Bypass 6: PrismaService re-exported through a const, via a plain object.
import { PrismaService } from '@/prisma/prisma.service';

const nsx = { PrismaService };

export const DbX = nsx.PrismaService;
