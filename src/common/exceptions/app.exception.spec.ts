import {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  UnauthorizedError,
} from './app.exception';

describe('AppError hierarchy', () => {
  it.each([
    [new BadRequestError('bad input'), 400, 'BAD_REQUEST', 'bad input'],
    [new UnauthorizedError(), 401, 'UNAUTHORIZED', 'Authentication required'],
    [
      new UnauthorizedError('key required'),
      401,
      'UNAUTHORIZED',
      'key required',
    ],
    [new ForbiddenError(), 403, 'FORBIDDEN', 'Access denied'],
    [new ForbiddenError('admins only'), 403, 'FORBIDDEN', 'admins only'],
    [new ConflictError('duplicate'), 409, 'CONFLICT', 'duplicate'],
    [new InternalError(), 500, 'INTERNAL_ERROR', 'Internal server error'],
    [new InternalError('broke'), 500, 'INTERNAL_ERROR', 'broke'],
  ] as const)(
    '%s carries statusCode %i and code %s',
    (error, statusCode, code, message) => {
      expect(error).toBeInstanceOf(AppError);
      expect(error.statusCode).toBe(statusCode);
      expect(error.code).toBe(code);
      expect(error.message).toBe(message);
      expect(error.isOperational).toBe(true);
    }
  );

  it('formats NotFoundError with an identifier', () => {
    const error = new NotFoundError('Widget', 'w-1');

    expect(error.statusCode).toBe(404);
    expect(error.code).toBe('NOT_FOUND');
    expect(error.message).toBe("Widget with identifier 'w-1' not found");
  });

  it('formats NotFoundError without an identifier', () => {
    const error = new NotFoundError('Widget');

    expect(error.message).toBe('Widget not found');
  });

  it('captures a stack trace', () => {
    expect(new BadRequestError('x').stack).toBeDefined();
  });
});
