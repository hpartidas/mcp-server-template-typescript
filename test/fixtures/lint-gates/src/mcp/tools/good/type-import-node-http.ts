// Compliant: a type-only import of node:http cannot make a call.
import type { IncomingMessage } from 'node:http';

export type Incoming = IncomingMessage;
