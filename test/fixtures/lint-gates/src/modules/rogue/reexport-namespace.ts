// Bypass 6: PrismaService re-exported through a namespace import.
import * as service from '@/prisma/prisma.service';

export const Db = service.PrismaService;
