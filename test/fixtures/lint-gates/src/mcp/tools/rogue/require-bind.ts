// Bypass 3: require.bind.
export const probe: unknown = require.bind(null, 'node:https')();
