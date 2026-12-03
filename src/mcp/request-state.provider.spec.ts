import type { ServerContext } from '@modelcontextprotocol/server';

import { type ConfigService } from '@/config/config.service';

import { RequestStateProvider } from './request-state.provider';

import type { VerifiedCaller } from '@/mcp/auth/verified-caller';
import { mint_verified_caller } from '@/mcp/auth/verified-caller.fixture';

// Real callers, built through the verifier (a VerifiedCaller cannot be
// built by hand). Map key is a test label; each of these callers has
// owner_key `user:<label>`.
const CALLERS = new Map<string, VerifiedCaller>();

beforeAll(async () => {
  for (const subject of ['user-a', 'user-b']) {
    CALLERS.set(subject, await mint_verified_caller({ subject }));
  }
  CALLERS.set('human-alice', await mint_verified_caller({ subject: 'alice' }));
  CALLERS.set(
    'machine-alice',
    await mint_verified_caller({ subject: 'alice', client_id: 'alice' })
  );
});

const KEY = 'a-request-state-hmac-key-at-least-32-bytes-long';

function make_config(key = KEY): ConfigService {
  return { config: { mcpRequestStateKey: key } } as unknown as ConfigService;
}

function make_ctx(method: string, clientId: string | undefined): ServerContext {
  return {
    mcpReq: { method },
    http:
      clientId === undefined
        ? undefined
        : {
            authInfo: {
              clientId,
              token: 't',
              scopes: [],
              caller: CALLERS.get(clientId),
            },
          },
  } as unknown as ServerContext;
}

describe('RequestStateProvider (MCP-NFR-SEC-0003)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('mints a state that verifies to the same payload under the same caller and method', async () => {
    const provider = new RequestStateProvider(make_config());
    const ctx = make_ctx('tools/call', 'user-a');

    const state = await provider.codec.mint({ widgetId: 'w-1' }, ctx);
    const payload = await provider.codec.verify(state, ctx);

    expect(payload).toEqual({ widgetId: 'w-1' });
  });

  it('rejects a state minted by human sub=alice when replayed by a machine token with sub=client_id=alice [MCP-FR-0011]', async () => {
    const provider = new RequestStateProvider(make_config());
    const state = await provider.codec.mint(
      { widgetId: 'w-1' },
      make_ctx('tools/call', 'human-alice')
    );

    await expect(
      provider.codec.verify(state, make_ctx('tools/call', 'machine-alice'))
    ).rejects.toThrow();
    await expect(
      provider.codec.verify(state, make_ctx('tools/call', 'human-alice'))
    ).resolves.toEqual({ widgetId: 'w-1' });
  });

  it('rejects a state replayed under a different caller (bind mismatch)', async () => {
    const provider = new RequestStateProvider(make_config());
    const state = await provider.codec.mint(
      { widgetId: 'w-1' },
      make_ctx('tools/call', 'user-a')
    );

    await expect(
      provider.codec.verify(state, make_ctx('tools/call', 'user-b'))
    ).rejects.toThrow();
  });

  it('rejects a state replayed under a different method (bind mismatch)', async () => {
    const provider = new RequestStateProvider(make_config());
    const state = await provider.codec.mint(
      { widgetId: 'w-1' },
      make_ctx('tools/call', 'user-a')
    );

    await expect(
      provider.codec.verify(state, make_ctx('prompts/get', 'user-a'))
    ).rejects.toThrow();
  });

  it('rejects a tampered state [MCP-NFR-SEC-0003]', async () => {
    const provider = new RequestStateProvider(make_config());
    const ctx = make_ctx('tools/call', 'user-a');
    const state = await provider.codec.mint({ widgetId: 'w-1' }, ctx);
    const tampered = flip_payload_bit(state);

    await expect(provider.codec.verify(tampered, ctx)).rejects.toThrow();
  });

  it('rejects a state replayed after its TTL has passed [MCP-NFR-SEC-0003]', async () => {
    jest.useFakeTimers({ now: Date.now() });
    const provider = new RequestStateProvider(make_config());
    const ctx = make_ctx('tools/call', 'user-a');
    const state = await provider.codec.mint({ widgetId: 'w-1' }, ctx);

    // TTL is 300s (RequestStateProvider) — jump past it.
    jest.setSystemTime(Date.now() + 301_000);

    await expect(provider.codec.verify(state, ctx)).rejects.toThrow();
  });

  it('binds on an empty string when there is no authenticated caller', async () => {
    const provider = new RequestStateProvider(make_config());
    const state = await provider.codec.mint(
      { widgetId: 'w-1' },
      make_ctx('tools/call', undefined)
    );

    await expect(
      provider.codec.verify(state, make_ctx('tools/call', undefined))
    ).resolves.toEqual({ widgetId: 'w-1' });
  });

  it("two providers built from the same key verify each other's minted state (fleet-wide key sharing)", async () => {
    const providerA = new RequestStateProvider(make_config());
    const providerB = new RequestStateProvider(make_config());
    const ctx = make_ctx('tools/call', 'user-a');

    const state = await providerA.codec.mint({ widgetId: 'w-1' }, ctx);

    await expect(providerB.codec.verify(state, ctx)).resolves.toEqual({
      widgetId: 'w-1',
    });
  });
});

/**
 * Flips one bit inside the DECODED bytes of the state's payload segment
 * (`v1.<payload>.<signature>`) — never a string character, and never the
 * segment's last character. Editing the last base64url character of a
 * string can only touch that character's unused padding bits (when the
 * segment length isn't a multiple of 4), which sometimes decode back to
 * the same byte value and leave the signature valid — the intermittent
 * failure this test used to have. Flipping a bit in an already-decoded
 * byte always changes the payload, so verification always rejects.
 */
function flip_payload_bit(state: string): string {
  const parts = state.split('.');
  const version = parts[0] ?? '';
  const payload = parts[1] ?? '';
  const signature = parts[2] ?? '';
  const bytes = Buffer.from(payload, 'base64url');
  const index = Math.floor(bytes.length / 2);
  const current = bytes[index] ?? 0;
  bytes[index] = current ^ 0x01;
  return `${version}.${bytes.toString('base64url')}.${signature}`;
}
