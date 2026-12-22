import type { NextFunction, Request, Response } from 'express';

import { isHttpError } from '../utils/errors';

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const statusCode =
    isHttpError(err) && err.status >= 400 && err.status < 600 ? err.status : 500;

  const message =
    statusCode >= 500
      ? 'Internal server error'
      : err instanceof Error
        ? err.message
        : 'Request failed';

  if (statusCode >= 500) {
    console.error(err);
  }

  res.status(statusCode).json({
    success: false,
    message,
  });
}
