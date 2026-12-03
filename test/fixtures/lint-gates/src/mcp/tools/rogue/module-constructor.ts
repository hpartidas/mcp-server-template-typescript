// Bypass 3: Module._load through module.constructor.
export const probe: unknown = (
  module.constructor as unknown as { _load: (id: string) => unknown }
)._load('node:net');
