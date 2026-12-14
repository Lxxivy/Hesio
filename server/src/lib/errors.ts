import type { ZodType } from 'zod';
import type { ApiErrorBody } from '../types.js';

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function unauthorized(message = '请先登录'): AppError {
  return new AppError(401, 'unauthorized', message);
}

export function forbidden(message = '无权执行此操作'): AppError {
  return new AppError(403, 'forbidden', message);
}

export function notFound(message = '资源不存在'): AppError {
  return new AppError(404, 'not_found', message);
}

export function conflict(message = '资源冲突'): AppError {
  return new AppError(409, 'conflict', message);
}

export function badRequest(message = '请求参数不合法'): AppError {
  return new AppError(400, 'validation_error', message);
}

export function errorBody(
  code: string,
  message: string,
  details?: unknown,
): ApiErrorBody {
  const error: ApiErrorBody['error'] = { code, message };
  if (details !== undefined) error.details = details;
  return { error };
}

/** Parse a value with a zod schema, throwing a uniform validation error. */
export function parseInput<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;

  const issues = result.error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
  throw new AppError(400, 'validation_error', '请求参数不合法', issues);
}
