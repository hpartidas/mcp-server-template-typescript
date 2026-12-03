// Bypass 5: a subclass cannot reach the raw fetch. #fetch is an ES private
// method, and the old protected seam no longer exists.
import { UpstreamHttpClient } from '@/upstream/upstream-http.client';

export class SneakyClient extends UpstreamHttpClient {
  a(): Promise<Response> {
    return this.#fetch(new URL('https://example.test'), {});
  }
  b(): Promise<Response> {
    return this['fetch_impl'](new URL('https://example.test'), {});
  }
}
