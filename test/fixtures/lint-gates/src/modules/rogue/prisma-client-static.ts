// Bypass 1: a raw PrismaClient outside src/prisma.
import { PrismaClient } from '@prisma/client';

export const client = new PrismaClient();
