// Bypass 6: PrismaService as a default export, through a plain object.
import { PrismaService } from '@/prisma/prisma.service';

const nsx = { PrismaService };

export default nsx.PrismaService;
