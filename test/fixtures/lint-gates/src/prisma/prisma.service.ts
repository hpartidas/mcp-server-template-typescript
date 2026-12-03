// Compliant: prisma.service.ts is the one file that imports the client.
import { PrismaClient } from '@prisma/client';

export class PrismaService extends PrismaClient {}
