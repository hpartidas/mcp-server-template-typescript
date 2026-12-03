// Bypass 5 inside the shared class itself: #fetch used outside the
// with_call_logging callback (the architecture test sees this), and a
// network module used in the class (lint sees this).
import { request as https_request } from 'node:https';

import { with_call_logging } from '@/common/observability/call-logger';

export class UpstreamHttpClient {
  async send(url: URL): Promise<Response> {
    return with_call_logging(
      { pinoLogger: undefined as never },
      { target: 'probe', operation: 'GET /' },
      () => this.#fetch(url, {})
    );
  }

  unlogged(url: URL): Promise<Response> {
    return this.#fetch(url, {});
  }

  bound(url: URL): Promise<Response> {
    return this.#fetch.call(this, url, {});
  }

  raw(url: URL): void {
    https_request(url).end();
  }

  #fetch(url: URL, init: RequestInit): Promise<Response> {
    const f: typeof fetch = fetch;
    return f(url, init);
  }
}
