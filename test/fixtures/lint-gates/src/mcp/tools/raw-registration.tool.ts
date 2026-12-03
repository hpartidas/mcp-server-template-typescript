// A tool registered on the SDK server directly, around ScopedRegistrar
// (ADR-MCP-0010 MCP-FR-0008). The call carries no manifest scope challenge.
interface RawServer {
  registerTool(name: string, config: object, cb: () => object): void;
}

export function register_raw_tool(server: RawServer): void {
  server.registerTool('widgets.raw', {}, () => ({ content: [] }));
}
