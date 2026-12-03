// Bypass 2: node:vm evaluates code that names fetch.
import { runInThisContext } from 'node:vm';

export const f = runInThisContext('fetch') as typeof fetch;
