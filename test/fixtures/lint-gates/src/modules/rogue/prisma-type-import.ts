// Compliant: a type-only import of Prisma cannot open a connection.
import type { Prisma } from '@prisma/client';

export type WidgetWhere = Prisma.WidgetWhereInput;
