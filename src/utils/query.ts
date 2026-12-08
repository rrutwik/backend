// Query strings are untrusted: they can be huge numbers, or arrays when a name is repeated.

/** A whole number from the query string, kept within [min, max]; `fallback` when there is none. */
export function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Math.floor(Number(value));
  if (!value || !Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export const queryString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
