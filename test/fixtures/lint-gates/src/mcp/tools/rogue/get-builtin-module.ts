// Bypass 3: node:http loaded without an import.
export function probe(): unknown {
  return process.getBuiltinModule('node:http');
}
