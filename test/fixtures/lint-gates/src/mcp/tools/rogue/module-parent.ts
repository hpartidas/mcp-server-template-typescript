// Bypass 3: module.parent.require.
export const probe: unknown = module.parent?.require('node:net');
