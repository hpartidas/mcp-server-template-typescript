import {
  get_principal,
  get_request_id,
  get_trace_id,
  new_trace_id,
  run_with_trace_context,
  set_principal,
  W3C_TRACE_ID_PATTERN,
} from './trace-context';

describe('trace-context [ADR-MCP-0011 Amendment A1]', () => {
  it('returns the trace id inside run_with_trace_context, and undefined outside it', () => {
    expect(get_trace_id()).toBeUndefined();

    const result = run_with_trace_context('trace-1', () => get_trace_id());

    expect(result).toBe('trace-1');
    expect(get_trace_id()).toBeUndefined();
  });

  it('carries the trace id through an async chain started inside run_with_trace_context', async () => {
    const observed = await run_with_trace_context('trace-async', async () => {
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      return get_trace_id();
    });

    expect(observed).toBe('trace-async');
  });

  it('set_principal is a no-op outside any request context', () => {
    expect(() =>
      set_principal({
        actor_id: 'user-a',
        auth_id: 'user-a',
        actor_type: 'user',
      })
    ).not.toThrow();
    expect(get_principal()).toBeUndefined();
  });

  it('set_principal makes the principal visible for the rest of the same request context, and get_principal is undefined before it is set', () => {
    run_with_trace_context('trace-2', () => {
      expect(get_principal()).toBeUndefined();
      set_principal({
        actor_id: 'user-b',
        auth_id: 'user-b',
        actor_type: 'machine',
      });
      expect(get_principal()).toEqual({
        actor_id: 'user-b',
        auth_id: 'user-b',
        actor_type: 'machine',
      });
    });
  });

  it('two nested/sequential contexts do not leak principal fields into each other', () => {
    run_with_trace_context('trace-3', () => {
      set_principal({ actor_id: 'a', auth_id: 'a', actor_type: 'user' });
      expect(get_principal()?.actor_id).toBe('a');
    });
    run_with_trace_context('trace-4', () => {
      expect(get_principal()).toBeUndefined();
    });
  });
});

describe('new_trace_id [ADR-MCP-0011 Amendment A1]', () => {
  it('returns a W3C trace id', () => {
    expect(new_trace_id()).toMatch(W3C_TRACE_ID_PATTERN);
  });

  it('draws again when the source returns the all-zero invalid value', () => {
    const draw = jest
      .fn()
      .mockReturnValueOnce('0'.repeat(32))
      .mockReturnValueOnce('f'.repeat(32));
    expect(new_trace_id(draw)).toBe('f'.repeat(32));
    expect(draw).toHaveBeenCalledTimes(2);
  });
});

describe('request id in the trace context [MCP-NFR-OBS-0005]', () => {
  it('carries a request id when given, and none when not', () => {
    expect(
      run_with_trace_context('a'.repeat(32), () => get_request_id(), 'req-1')
    ).toBe('req-1');
    expect(
      run_with_trace_context('a'.repeat(32), () => get_request_id())
    ).toBeUndefined();
    expect(get_request_id()).toBeUndefined();
  });
});
