import {
  completable,
  type CallToolResult,
  type GetPromptResult,
  type ReadResourceResult,
} from '@modelcontextprotocol/server';
import { z } from 'zod';

import type { ScopedRegistrar } from '@/mcp/scope-registration';

/**
 * The official MCP conformance suite's "everything"-reference-server
 * fixtures (@modelcontextprotocol/conformance 0.2.0-alpha.11), reimplemented
 * exactly to each scenario's printed "Server Implementation Requirements"
 * (captured verbatim via `npx @modelcontextprotocol/conformance server
 * --scenario <name>` against a running instance). These register through
 * the REAL {@link ScopedRegistrar} — the same one production tools use —
 * so every chassis guarantee (scope challenges, the app-callback guard, the
 * tool-error wrapper, output-schema validation) applies to them unchanged.
 *
 * Conformance-only: never imported by anything under src/, and the names
 * here (`test_*`, `test://*`) exist in no production map (see
 * conformance-fixture-scopes.ts and fixture-isolation.spec.ts).
 */

// A minimal valid 1x1 PNG (red pixel) — small, static, and exactly what the
// tools-call-image / prompts-get-with-image requirements ask for ("Use a
// minimal test image").
const MINIMAL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

/** A minimal valid WAV file (silence, built in code rather than hand-typed
 * base64 so its validity is inspectable from the construction, not trusted
 * blindly): 8kHz mono 16-bit PCM, 8 samples. */
function build_minimal_wav_base64(): string {
  const sampleRate = 8000;
  const numSamples = 8;
  const dataSize = numSamples * 2; // 16-bit mono
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // audio format: PCM
  buffer.writeUInt16LE(1, 22); // channels
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buffer.writeUInt16LE(2, 32); // block align
  buffer.writeUInt16LE(16, 34); // bits per sample
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  // Remaining bytes are already zero (silence).
  return buffer.toString('base64');
}

const MINIMAL_WAV_BASE64 = build_minimal_wav_base64();

function register_test_simple_text_tool(registrar: ScopedRegistrar): void {
  registrar.register_tool(
    'test_simple_text' as never,
    {
      title: 'Conformance: simple text',
      description: 'Conformance fixture. Returns a fixed text content block.',
    },
    (): CallToolResult => ({
      content: [
        { type: 'text', text: 'This is a simple text response for testing.' },
      ],
    })
  );
}

function register_test_image_content_tool(registrar: ScopedRegistrar): void {
  registrar.register_tool(
    'test_image_content' as never,
    {
      title: 'Conformance: image content',
      description: 'Conformance fixture. Returns a fixed image content block.',
    },
    (): CallToolResult => ({
      content: [
        { type: 'image', data: MINIMAL_PNG_BASE64, mimeType: 'image/png' },
      ],
    })
  );
}

function register_test_audio_content_tool(registrar: ScopedRegistrar): void {
  registrar.register_tool(
    'test_audio_content' as never,
    {
      title: 'Conformance: audio content',
      description: 'Conformance fixture. Returns a fixed audio content block.',
    },
    (): CallToolResult => ({
      content: [
        { type: 'audio', data: MINIMAL_WAV_BASE64, mimeType: 'audio/wav' },
      ],
    })
  );
}

function register_test_embedded_resource_tool(
  registrar: ScopedRegistrar
): void {
  registrar.register_tool(
    'test_embedded_resource' as never,
    {
      title: 'Conformance: embedded resource',
      description:
        'Conformance fixture. Returns a fixed embedded-resource content block.',
    },
    (): CallToolResult => ({
      content: [
        {
          type: 'resource',
          resource: {
            uri: 'test://embedded-resource',
            mimeType: 'text/plain',
            text: 'This is an embedded resource content.',
          },
        },
      ],
    })
  );
}

function register_test_multiple_content_types_tool(
  registrar: ScopedRegistrar
): void {
  registrar.register_tool(
    'test_multiple_content_types' as never,
    {
      title: 'Conformance: mixed content',
      description:
        'Conformance fixture. Returns text, image and resource content in one result.',
    },
    (): CallToolResult => ({
      content: [
        { type: 'text', text: 'Multiple content types test:' },
        { type: 'image', data: MINIMAL_PNG_BASE64, mimeType: 'image/png' },
        {
          type: 'resource',
          resource: {
            uri: 'test://mixed-content-resource',
            mimeType: 'application/json',
            text: JSON.stringify({ test: 'data', value: 123 }),
          },
        },
      ],
    })
  );
}

function register_test_error_handling_tool(registrar: ScopedRegistrar): void {
  registrar.register_tool(
    'test_error_handling' as never,
    {
      title: 'Conformance: error handling',
      description:
        'Conformance fixture. Always returns isError: true (MCP Rules § Tools: a business failure is a result, not a JSON-RPC error).',
    },
    (): CallToolResult => ({
      isError: true,
      content: [
        {
          type: 'text',
          text: 'This tool intentionally returns an error for testing',
        },
      ],
    })
  );
}

/** Narrow, type-safe read of `_meta.progressToken` — `_meta` is untrusted,
 * caller-shaped input (see `ctx.mcpReq._meta`'s own doc), so this never
 * assumes the field's type. */
function progress_token_from_meta(
  meta: Record<string, unknown> | undefined
): string | number | undefined {
  const token = meta?.['progressToken'];
  return typeof token === 'string' || typeof token === 'number'
    ? token
    : undefined;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function register_test_tool_with_progress_tool(
  registrar: ScopedRegistrar
): void {
  registrar.register_tool(
    'test_tool_with_progress' as never,
    {
      title: 'Conformance: progress notifications',
      description:
        'Conformance fixture. Sends three notifications/progress steps (0, 50, 100) when the request carries a progress token, with short delays between them.',
    },
    async (ctx): Promise<CallToolResult> => {
      const token = progress_token_from_meta(ctx.mcpReq._meta);
      for (const progress of [0, 50, 100]) {
        if (token !== undefined) {
          await ctx.mcpReq.notify({
            method: 'notifications/progress',
            params: { progressToken: token, progress, total: 100 },
          });
        }
        await delay(50);
      }
      return {
        content: [{ type: 'text', text: 'test_tool_with_progress executed' }],
      };
    }
  );
}

function register_test_static_text_resource(registrar: ScopedRegistrar): void {
  registrar.register_resource(
    'test-static-text' as never,
    {
      title: 'Conformance: static text resource',
      description: 'Conformance fixture. A fixed text/plain resource.',
      mimeType: 'text/plain',
    },
    (uri): ReadResourceResult => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'text/plain',
          text: 'This is the content of the static text resource.',
        },
      ],
    })
  );
}

function register_test_static_binary_resource(
  registrar: ScopedRegistrar
): void {
  registrar.register_resource(
    'test-static-binary' as never,
    {
      title: 'Conformance: static binary resource',
      description: 'Conformance fixture. A fixed image/png resource.',
      mimeType: 'image/png',
    },
    (uri): ReadResourceResult => ({
      contents: [
        { uri: uri.href, mimeType: 'image/png', blob: MINIMAL_PNG_BASE64 },
      ],
    })
  );
}

function register_test_template_resource(registrar: ScopedRegistrar): void {
  registrar.register_resource_template(
    'test-template' as never,
    { list: undefined },
    {
      title: 'Conformance: resource template',
      description:
        'Conformance fixture. Substitutes {id} into a small JSON document.',
      mimeType: 'application/json',
    },
    (uri, variables): ReadResourceResult => {
      const raw = variables['id'];
      const id = Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? '');
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify({
              id,
              templateTest: true,
              data: `Data for ID: ${id}`,
            }),
          },
        ],
      };
    }
  );
}

function register_test_simple_prompt(registrar: ScopedRegistrar): void {
  registrar.register_prompt(
    'test_simple_prompt' as never,
    {
      title: 'Conformance: simple prompt',
      description: 'Conformance fixture. A fixed prompt with no arguments.',
    },
    (): GetPromptResult => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: 'This is a simple prompt for testing.',
          },
        },
      ],
    })
  );
}

// The completion-complete scenario asks for `ref/prompt` completion on this
// prompt's `arg1` argument (MCP-Progress's sibling spec reference,
// completion/complete). Any non-empty, plausible candidate list satisfies
// the requirement ("completion support can be minimal... the capability
// just needs to be declared and the endpoint must respond correctly").
const ARG1_COMPLETION_CANDIDATES = ['paris', 'park', 'party', 'london'];

const PromptWithArgumentsSchema = z.object({
  arg1: completable(z.string(), (value) =>
    ARG1_COMPLETION_CANDIDATES.filter((candidate) =>
      candidate.startsWith(value)
    )
  ),
  arg2: z.string(),
});

function register_test_prompt_with_arguments(registrar: ScopedRegistrar): void {
  registrar.register_prompt(
    'test_prompt_with_arguments' as never,
    {
      title: 'Conformance: prompt with arguments',
      description:
        'Conformance fixture. A prompt that substitutes two required string arguments.',
      argsSchema: PromptWithArgumentsSchema,
    },
    ({ arg1, arg2 }): GetPromptResult => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Prompt with arguments: arg1='${arg1}', arg2='${arg2}'`,
          },
        },
      ],
    })
  );
}

const PromptWithEmbeddedResourceSchema = z.object({
  resourceUri: z.string(),
});

function register_test_prompt_with_embedded_resource(
  registrar: ScopedRegistrar
): void {
  registrar.register_prompt(
    'test_prompt_with_embedded_resource' as never,
    {
      title: 'Conformance: prompt with embedded resource',
      description:
        'Conformance fixture. Embeds the given resourceUri as a resource content block.',
      argsSchema: PromptWithEmbeddedResourceSchema,
    },
    ({ resourceUri }): GetPromptResult => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'resource',
            resource: {
              uri: resourceUri,
              mimeType: 'text/plain',
              text: 'Embedded resource content for testing.',
            },
          },
        },
        {
          role: 'user',
          content: {
            type: 'text',
            text: 'Please process the embedded resource above.',
          },
        },
      ],
    })
  );
}

function register_test_prompt_with_image(registrar: ScopedRegistrar): void {
  registrar.register_prompt(
    'test_prompt_with_image' as never,
    {
      title: 'Conformance: prompt with image',
      description: 'Conformance fixture. A fixed prompt with image content.',
    },
    (): GetPromptResult => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'image',
            data: MINIMAL_PNG_BASE64,
            mimeType: 'image/png',
          },
        },
        {
          role: 'user',
          content: { type: 'text', text: 'Please analyze the image above.' },
        },
      ],
    })
  );
}

/** Registers every conformance fixture, through the real
 * {@link ScopedRegistrar}. Called only from
 * {@link ConformanceMcpServerFactory.register_primitives}
 * (conformance-mcp-server.factory.ts). Order is arbitrary here (unlike
 * production's fixed-order requirement, MCP-FR-0003) — nothing in the
 * conformance suite depends on tools/list ordering. */
export function register_conformance_fixtures(
  registrar: ScopedRegistrar
): void {
  register_test_simple_text_tool(registrar);
  register_test_image_content_tool(registrar);
  register_test_audio_content_tool(registrar);
  register_test_embedded_resource_tool(registrar);
  register_test_multiple_content_types_tool(registrar);
  register_test_error_handling_tool(registrar);
  register_test_tool_with_progress_tool(registrar);
  register_test_static_text_resource(registrar);
  register_test_static_binary_resource(registrar);
  register_test_template_resource(registrar);
  register_test_simple_prompt(registrar);
  register_test_prompt_with_arguments(registrar);
  register_test_prompt_with_embedded_resource(registrar);
  register_test_prompt_with_image(registrar);
}
