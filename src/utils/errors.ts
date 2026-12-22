import createHttpError, { isHttpError, type HttpError } from 'http-errors';

export function httpError(statusCode: number, message: string): HttpError {
  return createHttpError(statusCode, message);
}

export { isHttpError };
export type { HttpError };
