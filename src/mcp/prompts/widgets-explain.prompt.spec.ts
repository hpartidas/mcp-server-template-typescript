import type { ServerContext } from '@modelcontextprotocol/server';

import { register_widgets_explain_prompt } from './widgets-explain.prompt';
import { ScopedRegistrar } from '@/mcp/scope-registration';
import { fake_sdk_server } from '@/mcp/sdk-registry.fixture';

type Handler = (
  args: { name: string },
  ctx: ServerContext
) => {
  messages: Array<{ role: string; content: { type: string; text: string } }>;
};

describe('widgets.explain prompt', () => {
  it('produces a one-message prompt naming the widget', () => {
    let handler!: Handler;
    const server = fake_sdk_server({
      registerPrompt: (_name: string, _config: unknown, cb: Handler) => {
        handler = cb;
        return {};
      },
    });

    register_widgets_explain_prompt(new ScopedRegistrar(server));
    const result = handler({ name: 'gizmo' }, {} as ServerContext);

    expect(result).toMatchObject({
      messages: [
        {
          role: 'user',
          content: { type: 'text', text: expect.stringContaining('gizmo') },
        },
      ],
    });
  });
});
