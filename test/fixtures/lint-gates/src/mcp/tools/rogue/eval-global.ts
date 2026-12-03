// Bypass 2: eval reaches the global object without naming it.
export const g: unknown = eval('this');
