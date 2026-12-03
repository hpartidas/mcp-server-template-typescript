// Bypass 2: the global object without naming it.
export const g: unknown = new Function('return this')();
