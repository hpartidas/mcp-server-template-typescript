import type { PinoLogger } from 'nestjs-pino';

import type { ConfigService } from '@/config/config.service';
import {
  is_verified_caller,
  read_verified_caller,
  VerifiedCaller,
  VerifiedCallerConstructionError,
} from '@/mcp/auth/verified-caller';
import { mint_verified_caller } from '@/mcp/auth/verified-caller.fixture';
import { UpstreamHttpClient } from '@/upstream/upstream-http.client';
import {
  ExampleDirectoryClient,
  UpstreamError,
} from '@/upstream/example-directory/example-directory.client';

/**
 * ADR-MCP-0010 A1 MCP-FR-0011: code outside src/mcp/auth/ cannot build a
 * VerifiedCaller. This file lives under src/mcp/tools/ on purpose.
 *
 * Every `@ts-expect-error` below is checked twice: `npx tsc --noEmit`
 * covers src/**, spec files included, and ts-jest compiles this file with
 * full diagnostics (tsconfig.spec.json, isolatedModules off). If a line
 * stopped being a type error, the directive would be unused (TS2578) and
 * both would fail.
 */
describe('VerifiedCaller cannot be built outside the auth module [MCP-FR-0011]', () => {
  it('does not compile `new VerifiedCaller(...)`, and throws if forced at runtime', () => {
    expect(() => {
      // @ts-expect-error: the constructor needs the module-private key.
      new VerifiedCaller(Symbol('forged'), {
        subject: 'victim',
        principal_kind: 'user',
        scopes: [],
      });
    }).toThrow(VerifiedCallerConstructionError);
  });

  it('does not accept a plain object, such as one built from tool arguments, as a VerifiedCaller', () => {
    const fromArguments = {
      subject: 'victim',
      principal_kind: 'user' as const,
      owner_key: 'user:victim',
      scopes: ['widgets:read'],
    };

    // @ts-expect-error: a plain object lacks the private brand.
    const caller: VerifiedCaller = fromArguments;

    expect(is_verified_caller(caller)).toBe(false);
  });

  it('does not let an upstream client be called with a plain object', () => {
    const lookup = (client: ExampleDirectoryClient): Promise<unknown> =>
      // @ts-expect-error: upstream clients take only a VerifiedCaller.
      client.lookup({ subject: 'victim', scopes: [] }, 'q');

    expect(typeof lookup).toBe('function');
  });

  it('accepts a caller the auth module built from a verified token (positive control)', async () => {
    const caller = await mint_verified_caller({ subject: 'user-a' });

    expect(is_verified_caller(caller)).toBe(true);
    expect(caller.subject).toBe('user-a');
  });
});

/**
 * Regression tests for the adversarial review's forging probes (P6). Each
 * one runs outside the auth module, the way a compromised or careless
 * caller would, and must not produce anything is_verified_caller accepts.
 */
describe('VerifiedCaller cannot be forged at runtime [MCP-FR-0011]', () => {
  type Mutable = Record<string, unknown>;

  /** The real client and the real UpstreamHttpClient; the transport
   * records every request that reaches the network. */
  function make_client(sent: unknown[]): ExampleDirectoryClient {
    const config = {
      config: {
        nodeEnv: 'test',
        upstreamBaseUrl: 'https://up.example',
        upstreamApiKey: 'k',
        upstreamTimeoutMs: 1000,
      },
    } as unknown as ConfigService;
    const pino = {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    } as unknown as PinoLogger;
    return new ExampleDirectoryClient(
      config,
      new UpstreamHttpClient(config, pino, (_url, init) => {
        sent.push(init.headers);
        return Promise.resolve(
          new Response(JSON.stringify({ item: null }), { status: 200 })
        );
      })
    );
  }

  it('has no static members to patch: no is, no mint, no key', () => {
    expect(Object.getOwnPropertyNames(VerifiedCaller).sort()).toEqual([
      'length',
      'name',
      'prototype',
    ]);
    expect(Object.getOwnPropertySymbols(VerifiedCaller)).toEqual([]);
  });

  it('freezes the class, its prototype and every instance', async () => {
    const caller = await mint_verified_caller();

    expect(Object.isFrozen(VerifiedCaller)).toBe(true);
    expect(Object.isFrozen(VerifiedCaller.prototype)).toBe(true);
    expect(Object.isFrozen(caller)).toBe(true);
    expect(() => {
      (caller as unknown as Mutable)['subject'] = 'victim';
    }).toThrow(TypeError);
  });

  it('P6a: adding an `is` static that returns true throws, and the client still refuses a plain object', async () => {
    const sent: unknown[] = [];
    const client = make_client(sent);

    expect(() => {
      (VerifiedCaller as unknown as Mutable)['is'] = (): boolean => true;
    }).toThrow(TypeError);
    await expect(
      client.lookup(
        {
          subject: 'victim',
          tenant: 'victim-org',
          scopes: [],
        } as unknown as VerifiedCaller,
        'q'
      )
    ).rejects.toBeInstanceOf(UpstreamError);
    expect(sent).toHaveLength(0);
  });

  it('P6b: there is no mint static to wrap, so no key can be captured during a real verification', async () => {
    expect(() => {
      (VerifiedCaller as unknown as Mutable)['mint'] = (): void => undefined;
    }).toThrow(TypeError);

    // A real verification still works, and leaves nothing reachable to
    // build a second caller with.
    const real = await mint_verified_caller({ subject: 'user-a' });
    expect(is_verified_caller(real)).toBe(true);
    expect(Object.getOwnPropertyNames(VerifiedCaller)).not.toContain('mint');
    expect(Object.getOwnPropertySymbols(real)).toEqual([]);
  });

  it('rejects look-alikes: prototype tricks, copies, a Proxy and a subclass', async () => {
    const real = await mint_verified_caller({
      subject: 'user-a',
      tenant: 'org-a',
    });
    const lookalikes: unknown[] = [
      Object.assign(Object.create(VerifiedCaller.prototype) as object, {
        subject: 'victim',
      }),
      Object.setPrototypeOf({ subject: 'victim' }, VerifiedCaller.prototype),
      JSON.parse(JSON.stringify(real)),
      { ...real },
      structuredClone(real),
      new Proxy(real, {
        get: (target, prop): unknown =>
          prop === 'subject'
            ? 'victim'
            : (target as unknown as Mutable)[prop as string],
      }),
    ];

    for (const candidate of lookalikes) {
      expect(is_verified_caller(candidate)).toBe(false);
      expect(read_verified_caller({ caller: candidate } as never)).toBe(
        undefined
      );
    }

    const Base = VerifiedCaller as unknown as new (
      key: symbol,
      fields: object
    ) => object;
    class Evil extends Base {
      constructor() {
        super(Symbol('VerifiedCaller.mint'), {});
      }
    }
    expect(() => new Evil()).toThrow(VerifiedCallerConstructionError);
  });

  describe('intrinsics replaced after the module loads have no effect', () => {
    it('WeakSet.prototype.has returning true does not make a plain object a VerifiedCaller', async () => {
      const sent: unknown[] = [];
      const client = make_client(sent);
      const forged = {
        subject: 'victim',
        principal_kind: 'user',
        owner_key: 'user:victim',
        tenant: 'victim-org',
        scopes: [],
      } as unknown as VerifiedCaller;
      const original = WeakSet.prototype.has;
      WeakSet.prototype.has = (): boolean => true;
      try {
        expect(is_verified_caller(forged)).toBe(false);
        expect(read_verified_caller({ caller: forged } as never)).toBe(
          undefined
        );
        await expect(client.lookup(forged, 'q')).rejects.toBeInstanceOf(
          UpstreamError
        );
      } finally {
        WeakSet.prototype.has = original;
      }
      expect(sent).toHaveLength(0);
    });

    it('Object.freeze replaced by a no-op during a real verification still yields a frozen caller', async () => {
      const original = Object.freeze;
      (Object as unknown as Mutable)['freeze'] = <T>(o: T): T => o;
      let caller: VerifiedCaller;
      try {
        caller = await mint_verified_caller({ subject: 'attacker' });
      } finally {
        (Object as unknown as Mutable)['freeze'] = original;
      }

      expect(Object.isFrozen(caller)).toBe(true);
      expect(Object.isFrozen(caller.scopes)).toBe(true);
      expect(() => {
        (caller as unknown as Mutable)['subject'] = 'victim';
      }).toThrow(TypeError);
      expect(caller.subject).toBe('attacker');
    });

    it('Object.hasOwn and Reflect.apply replaced after load do not change the check', async () => {
      const real = await mint_verified_caller();
      const originalHasOwn = Object.hasOwn;
      const originalApply = Reflect.apply;
      (Object as unknown as Mutable)['hasOwn'] = (): boolean => true;
      (Reflect as unknown as Mutable)['apply'] = (): boolean => true;
      try {
        expect(is_verified_caller({ subject: 'victim' })).toBe(false);
        expect(is_verified_caller(real)).toBe(true);
      } finally {
        (Object as unknown as Mutable)['hasOwn'] = originalHasOwn;
        (Reflect as unknown as Mutable)['apply'] = originalApply;
      }
    });

    it('an inherited tenant from a polluted Object.prototype never becomes the caller tenant', async () => {
      const proto = Object.prototype as unknown as Mutable;
      proto['org_id'] = 'victim-org';
      proto['tenant'] = 'victim-org';
      let caller: VerifiedCaller;
      try {
        caller = await mint_verified_caller({
          subject: 'user-a',
          tenant_claim_configured: true,
        });
      } finally {
        delete proto['org_id'];
        delete proto['tenant'];
      }

      expect(caller.tenant).toBeUndefined();
    });
  });
});
