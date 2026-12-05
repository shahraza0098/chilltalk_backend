/**
 * Minimal structured logger.
 *
 * Callers pass only non-sensitive context: internal ids, Clerk ids, event types and
 * error classifications. Never pass emails, phone numbers, names, request bodies,
 * headers or secrets.
 */

type LogContext = Record<string, string | number | boolean | null | undefined>;
type Level = 'info' | 'warn' | 'error';

function write(level: Level, message: string, context?: LogContext): void {
  const line = JSON.stringify({ level, message, ...context, time: new Date().toISOString() });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.info(line);
}

export const logger = {
  info: (message: string, context?: LogContext) => write('info', message, context),
  warn: (message: string, context?: LogContext) => write('warn', message, context),
  error: (message: string, context?: LogContext) => write('error', message, context),
};

/**
 * Reduces an unknown error to fields that are safe to log. Database and HTTP error
 * messages can embed row values (for example a unique-violation detail that contains
 * an email address), so the message itself is never included.
 */
export function describeError(error: unknown): LogContext {
  if (!(error instanceof Error)) return { errorType: typeof error };
  const details = error as Error & { sqlState?: unknown; constraint?: unknown; status?: unknown; code?: unknown };
  return {
    errorName: error.name,
    sqlState: typeof details.sqlState === 'string' ? details.sqlState : undefined,
    constraint: typeof details.constraint === 'string' ? details.constraint : undefined,
    status: typeof details.status === 'number' ? details.status : undefined,
    code: typeof details.code === 'string' ? details.code : undefined,
  };
}
