// Bypass 3: require.call.
export const probe: unknown = require.call(null, 'node:https');
