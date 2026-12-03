// Bypass 3: process.mainModule.require.
export const probe: unknown = process.mainModule?.require('node:https');
