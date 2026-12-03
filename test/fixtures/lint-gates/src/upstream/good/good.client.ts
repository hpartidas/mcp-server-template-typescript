import { Injectable } from '@nestjs/common';

import { UpstreamHttpClient } from '@/upstream/upstream-http.client';

/** Compliant: sends through the shared HTTP client, never fetch. */
@Injectable()
export class GoodClient {
  constructor(private readonly http: UpstreamHttpClient) {}

  async status(): Promise<number> {
    return this.http.send(
      {
        target: 'good',
        operation: 'GET /status',
        attempt: 1,
        finalAttempt: true,
        method: 'GET',
        url: new URL('https://example.test/status'),
        headers: {},
        timeoutMs: 1000,
      },
      (response, report) => {
        report({ outcome: 'ok', status: response.status });
        return Promise.resolve(response.status);
      }
    );
  }
}
