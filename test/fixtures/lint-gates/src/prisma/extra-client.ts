// src/prisma/ is not a blanket exemption: only prisma.service.ts may
// import the client.
import { PrismaClient } from '@prisma/client';

export const client = new PrismaClient();
