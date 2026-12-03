import type { GetPromptResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { ScopedRegistrar } from '@/mcp/scope-registration';

const ArgsSchema = z.object({
  name: z.string().min(1).max(100),
});

/** The template's one example prompt: a static template, no data access. */
export function register_widgets_explain_prompt(
  registrar: ScopedRegistrar
): void {
  registrar.register_prompt(
    'widgets.explain',
    {
      title: 'Explain a widget',
      description:
        'Produces a prompt asking the model to explain a widget by name, in one sentence.',
      argsSchema: ArgsSchema,
    },
    ({ name }): GetPromptResult => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Explain what the widget "${name}" is, in one sentence, using the tone of a product changelog.`,
          },
        },
      ],
    })
  );
}
