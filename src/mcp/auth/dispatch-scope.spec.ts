import type * as ToolScopesModule from '../tools/tool-scopes';
import { decide_dispatch, OPEN_METHODS } from './dispatch-scope';

// The shipped maps plus entries that exercise every branch: a template, a
// static URI a template also matches, two overlapping templates, and a
// scoped prompt.
jest.mock('../tools/tool-scopes', () => {
  const actual = jest.requireActual<typeof ToolScopesModule>(
    '../tools/tool-scopes'
  );
  return {
    ...actual,
    RESOURCE_SCOPES: {
      'w-tmpl': { uri_template: 'widgets://w/{id}', scopes: ['upstream:read'] },
      'w-admin': { uri: 'widgets://w/admin', scopes: ['widgets:write'] },
      ...actual.RESOURCE_SCOPES,
      'app-pub': {
        uri_template: 'app://h/public/{id}',
        scopes: ['upstream:read'],
      },
      'app-any': { uri_template: 'app://h/{a}/{b}', scopes: ['widgets:write'] },
    },
    PROMPT_SCOPES: {
      ...actual.PROMPT_SCOPES,
      'widgets.secret': ['widgets:read'],
    },
  };
});

function call(
  method: string,
  params: unknown,
  scopes: string[]
): ReturnType<typeof decide_dispatch> {
  return decide_dispatch({ jsonrpc: '2.0', id: 1, method, params }, scopes);
}

const ALLOWED = { kind: 'allowed' };
const UNLISTED = { kind: 'unlisted' };
function insufficient(...required: string[]): unknown {
  return { kind: 'insufficient', required };
}

const EVERY = ['widgets:read', 'widgets:write', 'upstream:read', 'admin:write'];

describe('decide_dispatch [MCP-NFR-SEC-0018]', () => {
  describe('tools/call', () => {
    it('allows a listed tool with its scopes, and names the scopes when they are missing', () => {
      expect(
        call('tools/call', { name: 'widgets.get' }, ['widgets:read'])
      ).toEqual(ALLOWED);
      expect(
        call('tools/call', { name: 'widgets.get' }, ['upstream:read'])
      ).toEqual(insufficient('widgets:read'));
    });

    it.each([
      ['an unlisted name', { name: 'admin.reset' }],
      ['a prototype key', { name: 'constructor' }],
      ['no name', {}],
      ['a non-string name', { name: 5 }],
      ['no params', undefined],
    ])(
      'sends %s to the unlisted server, whatever the token holds',
      (_label, params) => {
        expect(call('tools/call', params, EVERY)).toEqual(UNLISTED);
      }
    );
  });

  describe('resources/read', () => {
    it('uses a static URI before any template, as the SDK does [r8 adversarial F2]', () => {
      expect(
        call('resources/read', { uri: 'widgets://w/admin' }, ['widgets:write'])
      ).toEqual(ALLOWED);
      expect(
        call('resources/read', { uri: 'widgets://w/admin' }, ['upstream:read'])
      ).toEqual(insufficient('widgets:write'));
    });

    it('matches a template entry, and requires every matching template', () => {
      expect(
        call('resources/read', { uri: 'widgets://w/1' }, ['upstream:read'])
      ).toEqual(ALLOWED);
      expect(
        call('resources/read', { uri: 'app://h/public/1' }, ['upstream:read'])
      ).toEqual(insufficient('upstream:read', 'widgets:write'));
      expect(
        call('resources/read', { uri: 'app://h/public/1' }, [
          'upstream:read',
          'widgets:write',
        ])
      ).toEqual(ALLOWED);
    });

    it.each([
      ['a dot segment [r8 adversarial F1]', 'app://h/public/..'],
      ['an encoded dot segment [r8 adversarial F1]', 'app://h/public/%2e%2e'],
      ['a scheme case change', 'WIDGETS://summary'],
      ['a tab the parser drops', 'widgets://sum\tmary'],
      ['leading whitespace', ' widgets://summary'],
      ['a string that is not a URL', 'not a uri'],
      ['an unlisted URI', 'widgets://other'],
    ])('sends %s to the unlisted server', (_label, uri) => {
      expect(call('resources/read', { uri }, EVERY)).toEqual(UNLISTED);
    });

    it('sends a read with no URI to the unlisted server', () => {
      expect(call('resources/read', {}, EVERY)).toEqual(UNLISTED);
    });
  });

  it.each(['resources/list', 'resources/templates/list'])(
    '%s needs every resource scope',
    (method) => {
      expect(
        call(method, {}, ['widgets:read', 'widgets:write', 'upstream:read'])
      ).toEqual(ALLOWED);
      expect(call(method, {}, ['upstream:read'])).toEqual(
        insufficient('upstream:read', 'widgets:write', 'widgets:read')
      );
    }
  );

  describe('prompts/get', () => {
    it('allows a listed prompt with no scope, and a scoped one with its scope', () => {
      expect(call('prompts/get', { name: 'widgets.explain' }, [])).toEqual(
        ALLOWED
      );
      expect(
        call('prompts/get', { name: 'widgets.secret' }, ['widgets:read'])
      ).toEqual(ALLOWED);
      expect(call('prompts/get', { name: 'widgets.secret' }, [])).toEqual(
        insufficient('widgets:read')
      );
    });

    it('sends an unlisted or unnamed prompt to the unlisted server', () => {
      expect(call('prompts/get', { name: 'leak' }, EVERY)).toEqual(UNLISTED);
      expect(call('prompts/get', {}, EVERY)).toEqual(UNLISTED);
    });
  });

  describe('completion/complete (the SDK gives completers no auth context)', () => {
    it('maps a resource reference by URI template or static URI, and a prompt reference by name', () => {
      expect(
        call(
          'completion/complete',
          { ref: { type: 'ref/resource', uri: 'widgets://w/{id}' } },
          ['upstream:read']
        )
      ).toEqual(ALLOWED);
      expect(
        call(
          'completion/complete',
          { ref: { type: 'ref/resource', uri: 'widgets://summary' } },
          []
        )
      ).toEqual(insufficient('widgets:read'));
      expect(
        call(
          'completion/complete',
          { ref: { type: 'ref/prompt', name: 'widgets.secret' } },
          []
        )
      ).toEqual(insufficient('widgets:read'));
      expect(
        call(
          'completion/complete',
          { ref: { type: 'ref/prompt', name: 'widgets.explain' } },
          []
        )
      ).toEqual(ALLOWED);
    });

    it.each([
      [
        'an unlisted template',
        { ref: { type: 'ref/resource', uri: 'widgets://x/{id}' } },
      ],
      ['a resource ref with no URI', { ref: { type: 'ref/resource' } }],
      ['an unlisted prompt', { ref: { type: 'ref/prompt', name: 'leak' } }],
      [
        'an unknown ref type',
        { ref: { type: 'ref/other', name: 'widgets.explain' } },
      ],
      ['no ref', {}],
    ])('sends %s to the unlisted server', (_label, params) => {
      expect(call('completion/complete', params, EVERY)).toEqual(UNLISTED);
    });
  });

  it.each([...OPEN_METHODS])(
    'allows the open method %s with no scopes',
    (method) => {
      expect(call(method, {}, [])).toEqual(ALLOWED);
    }
  );

  it.each([
    'resources/subscribe',
    'logging/setLevel',
    'subscriptions/listen',
    'foo/bar',
  ])('sends %s, which is on no list, to the unlisted server', (method) => {
    expect(call(method, {}, EVERY)).toEqual(UNLISTED);
  });

  describe('body shapes', () => {
    it('lets a message with no method through to the SDK, which rejects it', () => {
      expect(
        decide_dispatch({ jsonrpc: '2.0', id: 1, result: {} }, [])
      ).toEqual(ALLOWED);
      expect(decide_dispatch(undefined, [])).toEqual(ALLOWED);
      expect(decide_dispatch('not json', [])).toEqual(ALLOWED);
      expect(decide_dispatch({ method: 5 }, [])).toEqual(ALLOWED);
    });

    it('parses a string or Buffer body the same way the SDK would', () => {
      const body = JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'widgets.get' },
      });
      expect(decide_dispatch(body, [])).toEqual(insufficient('widgets:read'));
      expect(decide_dispatch(Buffer.from(body), [])).toEqual(
        insufficient('widgets:read')
      );
    });

    it('in a batch, insufficient wins over unlisted, and unlisted over allowed', () => {
      const get = {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'widgets.get' },
      };
      const del = {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'widgets.delete' },
      };
      const nope = {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'nope' },
      };
      const list = { jsonrpc: '2.0', id: 4, method: 'tools/list' };

      expect(decide_dispatch([list, get, del, nope], [])).toEqual(
        insufficient('widgets:read', 'widgets:write')
      );
      expect(decide_dispatch([list, nope], [])).toEqual(UNLISTED);
      expect(decide_dispatch([list], [])).toEqual(ALLOWED);
    });
  });
});
