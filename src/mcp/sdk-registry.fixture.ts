import type { McpServer } from '@modelcontextprotocol/server';

type RegisterMethod = (...args: never[]) => unknown;
type Methods = Partial<
  Record<'registerTool' | 'registerResource' | 'registerPrompt', RegisterMethod>
>;
type Entry = Record<string, unknown>;

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/**
 * A stand-in for the SDK server in unit specs. Each given method runs as
 * written, then the call is recorded in the same `_registered*` maps the
 * real McpServer keeps, because ScopedRegistrar reads the live entry back
 * after every registration (ADR-MCP-0010 MCP-FR-0008).
 */
export function fake_sdk_server(methods: Methods): McpServer {
  const tools: Record<string, Entry> = {};
  const resources: Record<string, Entry> = {};
  const templates: Record<string, Entry> = {};
  const prompts: Record<string, Entry> = {};
  const call = (name: keyof Methods, args: unknown[]): unknown =>
    (methods[name] as ((...a: unknown[]) => unknown) | undefined)?.(...args);
  return {
    _registeredTools: tools,
    _registeredResources: resources,
    _registeredResourceTemplates: templates,
    _registeredPrompts: prompts,
    registerTool: (...args: unknown[]): unknown => {
      tools[args[0] as string] = {
        scopeChallenge: field(args[1], 'scopeChallenge'),
      };
      return call('registerTool', args);
    },
    registerResource: (...args: unknown[]): unknown => {
      const [name, target, config] = args;
      if (typeof target === 'string') {
        resources[target] = {
          name,
          scopeChallenge: field(config, 'scopeChallenge'),
        };
      } else {
        templates[name as string] = {
          scopeChallenge: field(config, 'scopeChallenge'),
          resourceTemplate: { listCallback: field(target, 'listCallback') },
        };
      }
      return call('registerResource', args);
    },
    registerPrompt: (...args: unknown[]): unknown => {
      prompts[args[0] as string] = {
        scopeChallenge: field(args[1], 'scopeChallenge'),
      };
      return call('registerPrompt', args);
    },
  } as unknown as McpServer;
}
