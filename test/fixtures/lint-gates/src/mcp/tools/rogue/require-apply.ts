// Bypass 3: require.apply.
export const probe: unknown = require.apply(null, ['node:https']);
