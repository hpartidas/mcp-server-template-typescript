import { randomBytes } from 'node:crypto';

import { ResourceTemplate } from '@modelcontextprotocol/server';
import type { PinoLogger } from 'nestjs-pino';

import { AppError } from '@/common/exceptions';
import { log_failure } from '@/common/observability/failure-logger';

/**
 * ADR-MCP-0011 Amendment A1, MCP-NFR-OBS-0004: an exception in the app's
 * own code, inside a callback the SDK calls, is a server fault. The guard
 * here logs it once, as a `failure` at `error`, at the moment it is thrown
 * (with the request's trace context), and rethrows a sanitized
 * {@link AppFaultError} so the caller never sees the exception's text.
 * Nothing about an app fault depends on the SDK's error hooks or on the
 * response.
 *
 * The SDK then reports the sanitized error through `onerror`, sometimes as
 * the same object and sometimes rewrapped in a new Error whose text embeds
 * it. sdk-error.ts skips both, so a fault is logged once: by object (a
 * module-private WeakSet) or by {@link APP_FAULT_TAG}, a per-process random
 * tag that appears only in text the SDK sends to `onerror`, never in text
 * sent to a caller.
 *
 * A known {@link AppError} is not a fault: its message is written for the
 * caller, so it passes through unchanged.
 */

/** Marks SDK error-hook text that reports an already-logged app fault. */
export const APP_FAULT_TAG = `[app-fault:${randomBytes(8).toString('hex')}]`;

const app_faults = new WeakSet<Error>();

/** What the caller receives in place of an app callback's exception. Its
 * message is generic; its `toString()` (which the SDK uses when it
 * rewraps a notification handler's error for `onerror`) carries the tag. */
export class AppFaultError extends Error {
  constructor() {
    super('Internal error');
    this.name = 'AppFaultError';
    app_faults.add(this);
  }

  override toString(): string {
    return `AppFaultError ${APP_FAULT_TAG}`;
  }
}

/** An error whose message the SDK only ever sends to `onerror` (the
 * requestState verify hook's), tagged so that report is skipped. */
export class HandledSdkError extends Error {
  constructor(what: string) {
    super(`${what} ${APP_FAULT_TAG}`);
    this.name = 'HandledSdkError';
    app_faults.add(this);
  }
}

/** True when `err` is, or reports, an app fault already logged. */
export function is_handled_app_fault(err: Error): boolean {
  return app_faults.has(err) || err.message.includes(APP_FAULT_TAG);
}

/** Logs `err` once as a `failure` at `error` and returns the sanitized
 * error to rethrow. */
export function report_app_fault(
  pinoLogger: PinoLogger,
  err: unknown,
  where: string
): AppFaultError {
  log_failure(pinoLogger, err, `${where} failed`);
  return new AppFaultError();
}

/** Wraps an app callback, sync or async, so what it throws is logged as a
 * failure and replaced by an {@link AppFaultError}. An {@link AppError}
 * passes through. */
export function guard_app_callback<A extends unknown[], R>(
  fn: (...args: A) => R,
  pinoLogger: PinoLogger,
  where: string
): (...args: A) => R {
  const on_error = (err: unknown): never => {
    if (err instanceof AppError || err instanceof AppFaultError) throw err;
    throw report_app_fault(pinoLogger, err, where);
  };
  return (...args: A): R => {
    let result: R;
    try {
      result = fn(...args);
    } catch (err) {
      return on_error(err);
    }
    if (result instanceof Promise) {
      return result.catch(on_error) as R;
    }
    return result;
  };
}

type AnyFn = (...args: unknown[]) => unknown;

interface TemplateCallbacks {
  list?: AnyFn;
  complete?: Record<string, AnyFn>;
}

function guard_template(
  template: ResourceTemplate,
  pinoLogger: PinoLogger,
  where: string
): ResourceTemplate {
  const callbacks = (template as unknown as { _callbacks: TemplateCallbacks })
    ._callbacks;
  const complete: Record<string, AnyFn> = {};
  for (const [variable, fn] of Object.entries(callbacks.complete ?? {})) {
    complete[variable] = guard_app_callback(fn, pinoLogger, where);
  }
  return new ResourceTemplate(template.uriTemplate, {
    list:
      callbacks.list === undefined
        ? undefined
        : guard_app_callback(callbacks.list, pinoLogger, where),
    complete,
  } as never);
}

function guard_args(
  args: unknown[],
  pinoLogger: PinoLogger,
  where: string
): unknown[] {
  return args.map((arg) => {
    if (typeof arg === 'function') {
      return guard_app_callback(arg as AnyFn, pinoLogger, where);
    }
    if (arg instanceof ResourceTemplate) {
      return guard_template(arg, pinoLogger, where);
    }
    // A plain config object: guard its function-valued properties
    // (`scopeChallenge`). Schemas and other class instances are left alone.
    if (
      typeof arg === 'object' &&
      arg !== null &&
      Object.getPrototypeOf(arg) === Object.prototype
    ) {
      const copy: Record<string, unknown> = { ...arg };
      for (const [key, value] of Object.entries(copy)) {
        if (typeof value === 'function') {
          copy[key] = guard_app_callback(value as AnyFn, pinoLogger, where);
        }
      }
      return copy;
    }
    return arg;
  });
}

function patch(
  target: Record<string, unknown>,
  method: string,
  pinoLogger: PinoLogger,
  where: string
): void {
  const original = (target[method] as AnyFn).bind(target);
  target[method] = (...args: unknown[]): unknown =>
    original(...guard_args(args, pinoLogger, where));
}

/** The registration surface install_app_callback_guard patches. */
export interface GuardableServer {
  registerTool: unknown;
  registerResource: unknown;
  registerPrompt: unknown;
  server: { setNotificationHandler: unknown };
}

/** Guards every handler, ResourceTemplate callback, notification handler
 * and function-valued config property (a scope challenge resolver)
 * registered on `server` afterwards. */
export function install_app_callback_guard(
  server: GuardableServer,
  pinoLogger: PinoLogger
): void {
  const registrar = server as unknown as Record<string, unknown>;
  patch(registrar, 'registerTool', pinoLogger, 'A tool callback');
  patch(registrar, 'registerResource', pinoLogger, 'A resource callback');
  patch(registrar, 'registerPrompt', pinoLogger, 'A prompt callback');
  patch(
    server.server,
    'setNotificationHandler',
    pinoLogger,
    'A notification handler'
  );
}
