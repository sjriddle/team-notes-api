import {
  type ArgumentsHost,
  Catch,
  HttpException,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';

const frames = (stack: unknown) =>
  typeof stack === 'string'
    ? stack
        .split('\n')
        .filter((line) => /^\s+at /.test(line))
        .join('\n')
    : undefined;

/**
 * What to log for an unexpected error. A failed query carries its bound
 * parameters (note text, password hashes) in both its message and its stack,
 * so those are rebuilt from the SQL text and the driver's reason only.
 */
export function describeUnknownError(err: unknown): {
  message: string;
  stack?: string;
} {
  if (!(err instanceof Error)) return { message: 'Non-error value thrown' };
  const query = (err as { query?: unknown }).query;
  if (typeof query === 'string') {
    const cause = err.cause as { message?: string; code?: string } | undefined;
    const reason =
      [cause?.code, cause?.message].filter(Boolean).join(' ') || 'query failed';
    return { message: `${reason}; query: ${query}`, stack: frames(err.stack) };
  }
  return { message: `${err.name}: ${err.message}`, stack: frames(err.stack) };
}

/** Errors from Express middleware (body too large, malformed JSON) carry their own 4xx status. */
function isClientError(err: unknown) {
  const status = (err as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === 'number' && status >= 400 && status < 500;
}

/** Answers unexpected errors with a plain 500 and logs them without request data. */
@Catch()
export class ErrorsFilter extends BaseExceptionFilter {
  private readonly log = new Logger('Errors');

  override catch(exception: unknown, host: ArgumentsHost) {
    if (exception instanceof HttpException || isClientError(exception)) {
      return super.catch(exception, host);
    }
    const { message, stack } = describeUnknownError(exception);
    this.log.error(message, stack);
    return super.catch(new InternalServerErrorException(), host);
  }
}
