import type { NextFunction, Request, Response } from 'express';

import { httpError } from '../utils/errors';

export function notFound(req: Request, _res: Response, next: NextFunction): void {
  next(httpError(404, `Route ${req.method} ${req.originalUrl} not found`));
}
