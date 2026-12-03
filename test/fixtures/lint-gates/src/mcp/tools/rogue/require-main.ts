// Bypass 3: require.main.require.
export const probe: unknown = require.main?.require('node:http');
