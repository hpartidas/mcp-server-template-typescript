// Bypass 6: PrismaService re-exported through a const.
import { PrismaService } from '@/prisma/prisma.service';

export const Db = PrismaService;
