// Bypass 1, the driver adapter.
import { PrismaPg } from '@prisma/adapter-pg';

export const adapter = new PrismaPg({ connectionString: 'postgres://x' });
