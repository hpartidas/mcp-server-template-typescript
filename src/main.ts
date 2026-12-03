import 'reflect-metadata';

import compression from '@fastify/compress';
import helmet from '@fastify/helmet';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import {
  Logger as PinoLogger,
  PinoLogger as PinoStructuredLogger,
} from 'nestjs-pino';

import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { ConfigService } from './config/config.service';

async function bootstrap(): Promise<void> {
  // Parsed once, standalone, before the Fastify adapter exists — the
  // adapter's bodyLimit must be set at construction, before Nest DI is
  // available. ConfigService's own constructor does the parsing (no DI
  // dependencies), so this is safe to build ahead of `NestFactory.create`;
  // the real singleton instance created afterward via DI re-parses the same
  // environment (idempotent, deterministic).
  const bootConfig = new ConfigService().config;

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ bodyLimit: bootConfig.mcpMaxRequestBodyBytes }),
    { bufferLogs: true }
  );

  // Route Nest logs through pino (structured JSON + request id).
  app.useLogger(app.get(PinoLogger));

  const configService = app.get(ConfigService);
  const { port, host, nodeEnv } = configService.config;

  await app.register(helmet);
  await app.register(compression);

  // No app.enableCors(): MCP's Origin/Host allowlist (MCP-NFR-SEC-0001,
  // applied to /mcp by McpModule) is the transport-level defense against a
  // browser page reaching this server; remote MCP clients are typically not
  // browser code, so no CORS response headers are issued by default — a
  // conservative, deny-by-default posture rather than a wildcard-origin one.

  app.useGlobalFilters(
    new AllExceptionsFilter(
      configService,
      await app.resolve(PinoStructuredLogger)
    )
  );

  app.enableShutdownHooks();

  // HOST defaults to loopback (config.schema.ts); containers set 0.0.0.0.
  await app.listen({ port, host });

  const logger = new Logger('Bootstrap');
  logger.log(`Server running on ${host}:${port}`);
  logger.log(`Environment: ${nodeEnv}`);
}

bootstrap().catch((err: unknown) => {
  const logger = new Logger('Bootstrap');
  logger.error('Failed to bootstrap application', err);
  process.exit(1);
});
