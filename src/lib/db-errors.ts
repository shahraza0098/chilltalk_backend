/**
 * True when `error` (or an error it wraps) is a Postgres unique violation (SQLSTATE 23505).
 * Prisma surfaces driver failures as errors carrying `sqlState`; ORM layers may wrap them in `cause`.
 */
export function isUniqueViolation(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current instanceof Error && depth < 5; depth++) {
    if ((current as Error & { sqlState?: unknown }).sqlState === '23505') return true;
    current = current.cause;
  }
  return false;
}
