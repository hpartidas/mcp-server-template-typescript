import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import { type FastifyReply, type FastifyRequest } from 'fastify';
import type { PinoLogger } from 'nestjs-pino';
import { ZodError } from 'zod';

import { ConfigService } from '../../config/config.service';
import { log_failure } from '../observability/failure-logger';
import { AppError } from '../exceptions/app.exception';

interface ErrorResponse {
  status: 'error';
  message: string;
  code?: string;
  details?: unknown;
  stack?: string;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly pinoLogger: PinoLogger
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<FastifyReply>();
    const request = ctx.getRequest<FastifyRequest>();

    const { nodeEnv } = this.configService.config;
    const body: ErrorResponse = {
      status: 'error',
      message: 'Internal server error',
    };
    let statusCode = 500;

    if (exception instanceof AppError) {
      statusCode = exception.statusCode;
      body.message = exception.message;
      body.code = exception.code;
    } else if (exception instanceof ZodError) {
      statusCode = 400;
      body.message = 'Validation error';
      body.code = 'VALIDATION_ERROR';
      body.details = exception.issues;
    } else if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const httpResponse = exception.getResponse();
      if (typeof httpResponse === 'string') {
        body.message = httpResponse;
      } else if (typeof httpResponse === 'object' && httpResponse !== null) {
        const obj = httpResponse as Record<string, unknown>;
        if (typeof obj['message'] === 'string') {
          body.message = obj['message'];
        } else if (Array.isArray(obj['message'])) {
          body.message = 'Validation error';
          body.details = obj['message'];
        } else {
          body.message = exception.message;
        }
        if (typeof obj['code'] === 'string') {
          body.code = obj['code'];
        }
      }
    } else if (exception instanceof Error) {
      body.message =
        nodeEnv === 'production' ? 'Internal server error' : exception.message;
      if (nodeEnv !== 'production' && exception.stack) {
        body.stack = exception.stack;
      }
    }

    if (statusCode >= 500) {
      // ADR-MCP-0011 Amendment A1, MCP-NFR-OBS-0004: a 500+ here is always an
      // unexpected exception — AppError/ZodError/HttpException map to their
      // own status codes above and never reach this branch. Exactly ONE
      // `failure` line at error, through the shared pino call — review
      // round 1 fix (2026-09-30): this used to ALSO log through the plain
      // NestJS `Logger` with the exception's own `.stack`, a second, ad hoc
      // log call for the same fault (CLAUDE.md § Logging forbids this) that
      // put the raw exception message back into the pino stream (`main.ts`
      // bridges the NestJS Logger into the same pino destination). `message`
      // is a FIXED safe string — never `body.message`, which carries the
      // raw exception text in development.
      log_failure(this.pinoLogger, exception, 'Internal server error');
    } else if (statusCode === 401 || statusCode === 403) {
      // Log authentication/authorization failures (OWASP A09). The path
      // only: a query string can carry a token or user data. No client IP:
      // ADR-MCP-0011's fields do not include one.
      this.logger.warn(
        `Auth failure ${statusCode} ${request.method} ${request.url.replace(/[?#].*$/s, '')}`
      );
    }

    void response.status(statusCode).send(body);
  }
}
