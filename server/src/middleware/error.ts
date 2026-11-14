import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { logger } from '../utils/logger';

export class AppError extends Error {
  /**
   * Machine-readable error code + extra payload for clients that branch on
   * the failure rather than just printing it (402 INSUFFICIENT_THREADS needs
   * `balance`/`needed`; 403 PLUS_REQUIRED opens the paywall). Both are
   * additive: `error.message` keeps working for every existing caller.
   */
  public code?: string;
  public details?: Record<string, unknown>;

  constructor(
    public statusCode: number,
    public message: string,
    public isOperational = true
  ) {
    super(message);
    Object.setPrototypeOf(this, AppError.prototype);
  }

  /** `throw new AppError(403, 'Plus required').withCode('PLUS_REQUIRED')` */
  withCode(code: string, details?: Record<string, unknown>): AppError {
    this.code = code;
    this.details = details;
    return this;
  }
}

export function errorHandler(
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction
) {
  if (err instanceof AppError) {
    // `code`/`details` are mirrored at the top level AND inside `error` so a
    // client can read either without a version dance.
    const extra = {
      ...(err.code ? { code: err.code } : {}),
      ...(err.details || {}),
    };
    return res.status(err.statusCode).json({
      error: { message: err.message, statusCode: err.statusCode, ...extra },
      ...extra,
    });
  }

  if (err instanceof ZodError) {
    return res.status(400).json({
      error: {
        message: err.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join(', '),
        statusCode: 400,
      },
    });
  }

  // Handle body-parser / JSON syntax errors
  if ('status' in err && (err as any).status === 400) {
    return res.status(400).json({
      error: { message: (err as any).message || 'Bad request', statusCode: 400 },
    });
  }

  logger.error('Unhandled error:', err);

  return res.status(500).json({
    error: { message: 'Internal server error', statusCode: 500 },
  });
}
