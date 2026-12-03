// Bypass 2: the SDK's default export through { default as sdk }.
import { default as sdk } from '@modelcontextprotocol/server';

export const probe: unknown = sdk;
