// Bypass 5: an upstream client that imports the call logger and calls
// fetch inside it, but not through the shared UpstreamHttpClient.
import type { PinoLogger } from 'nestjs-pino';

import { with_call_logging } from '@/common/observability/call-logger';

export async function probe(pinoLogger: PinoLogger): Promise<Response> {
  return with_call_logging(
    { pinoLogger },
    { target: 'rogue', operation: 'GET /' },
    () => fetch('https://example.test')
  );
}
