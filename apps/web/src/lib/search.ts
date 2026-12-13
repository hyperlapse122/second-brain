/**
 * Tiny URL search validators. Route `validateSearch` runs in the client entry
 * chunk, so these replace zod there and keep it out of the initial bundle.
 */
type Parser<T> = (value: unknown) => T | undefined;

export const str: Parser<string> = (value) =>
  typeof value === "string" && value !== "" ? value : typeof value === "number" ? String(value) : undefined;

export const bool: Parser<boolean> = (value) =>
  value === true || value === "true" ? true : value === false || value === "false" ? false : undefined;

export function oneOf<const T extends string>(values: readonly T[]): Parser<T> {
  return (value) => (typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : undefined);
}

export function searchSchema<T extends Record<string, unknown>>(shape: { [K in keyof T]: Parser<T[K]> }) {
  return (input: Record<string, unknown>): Partial<T> => {
    const out: Partial<T> = {};
    for (const key in shape) {
      const value = shape[key](input[key]);
      if (value !== undefined) out[key] = value;
    }
    return out;
  };
}
