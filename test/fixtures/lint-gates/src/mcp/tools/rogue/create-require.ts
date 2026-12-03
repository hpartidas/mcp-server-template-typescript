// Bypass 3: createRequire from node:module.
import { createRequire } from 'node:module';

const load = createRequire(__filename);
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
export const http = load('node:http');
